import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Transmuter

/-!
  Pure BTEQ 2.5 p. 4 & p. 14 Agent Registry & Marketplace (`Equanimity.Agents.Market`).
  Models agent creation, run-state control, listing, ownership-transferring purchase
  with conserved stone accounting, and daily world-hosting billing that automatically
  halts unpaid hosted agents.
-/

namespace Equanimity.Agents

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Transmuter

/-! ## 1. Closed Agent Registry & Marketplace Types -/

/-- Concept: Every AgentHostMode is a closed hosting mode distinguishing player-supplied hardware from stone-billed world hosting. -/
inductive AgentHostMode where
  | playerHardware
  | worldHosted (feePerDay : Stone)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgentRunState is a closed execution state for a registered agent. -/
inductive AgentRunState where
  | stopped
  | running
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgentListing is a closed marketplace listing state for a registered agent. -/
inductive AgentListing where
  | unlisted
  | forSale (price : Stone)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgentRecord is a value capturing a registered agent's identifier, owner, name, hosting mode, run state, and marketplace listing. -/
structure AgentRecord where
  id       : ActionCount
  owner    : PlayerId
  name     : NonEmptyText
  hostMode : AgentHostMode
  runState : AgentRunState
  listing  : AgentListing
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgentError is a closed failure reason for agent registry and marketplace operations. -/
inductive AgentError where
  | notOwner
  | notForSale
  | buyerIsOwner
  | insufficientStones
  | worldCannotOwnAgent
  | agentNotFound
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgentPurchaseResult is a value recording the transferred agent and conserved stone balances after a marketplace purchase. -/
structure AgentPurchaseResult where
  updatedAgent   : AgentRecord
  buyerRemaining : Stone
  sellerUpdated  : Stone
  overflow       : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every HostingBillingResult is a closed outcome of billing one day of hosting for a registered agent. -/
inductive HostingBillingResult where
  | noFeeRequired (agent : AgentRecord) (silo : Stone)
  | billed (agent : AgentRecord) (remainingSilo : Stone) (paidToWorld : Stone)
  | stoppedInsufficientFunds (agent : AgentRecord) (silo : Stone)
  deriving Repr, BEq, DecidableEq

/-! ## 2. Pure Agent Registry & Marketplace Operations -/

/-- Register a new agent in `.stopped` and `.unlisted` state, rejecting `PlayerId.world` as owner. -/
def createAgent (id : ActionCount) (owner : PlayerId) (name : NonEmptyText)
    (mode : AgentHostMode) : Except AgentError AgentRecord :=
  if owner = PlayerId.world then
    .error .worldCannotOwnAgent
  else
    .ok {
      id       := id
      owner    := owner
      name     := name
      hostMode := mode
      runState := .stopped
      listing  := .unlisted
    }

/-- Transition an agent's execution state when invoked by its current owner. -/
def setRunState (agent : AgentRecord) (actor : PlayerId) (next : AgentRunState) :
    Except AgentError AgentRecord :=
  if actor ≠ agent.owner then
    .error .notOwner
  else
    .ok { agent with runState := next }

/-- List an agent for sale on the marketplace at `price` when invoked by its current owner. -/
def listForSale (agent : AgentRecord) (actor : PlayerId) (price : Stone) :
    Except AgentError AgentRecord :=
  if actor ≠ agent.owner then
    .error .notOwner
  else
    .ok { agent with listing := .forSale price }

/-- Execute a conserved marketplace purchase, transferring ownership to `buyer` and resetting the agent to `.stopped` and `.unlisted`. -/
def buyAgent (agent : AgentRecord) (buyer : PlayerId) (buyerSilo sellerSilo : Stone) :
    Except AgentError AgentPurchaseResult :=
  match agent.listing with
  | .unlisted => .error .notForSale
  | .forSale price =>
    if buyer = PlayerId.world then
      .error .worldCannotOwnAgent
    else if buyer = agent.owner then
      .error .buyerIsOwner
    else
      match Transmuter.transmute buyerSilo price with
      | .error .insufficientSilo => .error .insufficientStones
      | .ok tx =>
        let imb := Stone.imbue sellerSilo tx.produced
        .ok {
          updatedAgent   := { agent with owner := buyer, runState := .stopped, listing := .unlisted }
          buyerRemaining := tx.remaining
          sellerUpdated  := imb.1
          overflow       := imb.2
        }

/-- Bill one day of hosting for an agent; automatically halts a running world-hosted agent when payment fails. -/
def billHostedAgentDay (agent : AgentRecord) (ownerSilo : Stone) : HostingBillingResult :=
  match agent.runState with
  | .stopped => .noFeeRequired agent ownerSilo
  | .running =>
    match agent.hostMode with
    | .playerHardware => .noFeeRequired agent ownerSilo
    | .worldHosted fee =>
      match Transmuter.transmute ownerSilo fee with
      | .ok tx => .billed agent tx.remaining tx.spent
      | .error .insufficientSilo =>
        .stoppedInsufficientFunds { agent with runState := .stopped } ownerSilo

/-! ## 3. Kernel-Checked Conservation & Billing Theorems -/

/-- Enforces: INV-AGT-01 -/
theorem buyAgent_conserves_stones_and_transfers_owner
    (agent : AgentRecord) (buyer : PlayerId) (buyerSilo sellerSilo : Stone)
    (res : AgentPurchaseResult)
    (h : buyAgent agent buyer buyerSilo sellerSilo = .ok res) :
    res.updatedAgent.owner = buyer ∧
    res.updatedAgent.runState = .stopped ∧
    res.updatedAgent.listing = .unlisted ∧
    res.buyerRemaining.weight.val + res.sellerUpdated.weight.val + res.overflow.weight.val ≤
      buyerSilo.weight.val + sellerSilo.weight.val := by
  unfold buyAgent at h
  cases hList : agent.listing with
  | unlisted =>
    rw [hList] at h
    cases h
  | forSale price =>
    rw [hList] at h
    dsimp only at h
    by_cases hWorld : buyer = PlayerId.world
    · rw [ite_eq_left hWorld] at h
      cases h
    · rw [ite_eq_right hWorld] at h
      by_cases hOwner : buyer = agent.owner
      · rw [ite_eq_left hOwner] at h
        cases h
      · rw [ite_eq_right hOwner] at h
        cases hTx : Transmuter.transmute buyerSilo price with
        | error err =>
          cases err
          rw [hTx] at h
          cases h
        | ok tx =>
          rw [hTx] at h
          cases h
          have hMass := Transmuter.transmute_never_creates_mass buyerSilo price tx hTx
          have hImb := Stone.imbue_conserves_weight sellerSilo tx.produced
          refine ⟨rfl, rfl, rfl, ?_⟩
          dsimp only
          omega

/-- Enforces: INV-AGT-02 -/
theorem billHostedAgentDay_stops_when_unpaid
    (agent : AgentRecord) (fee ownerSilo : Stone) (err : TransmuteError)
    (hRun : agent.runState = .running)
    (hMode : agent.hostMode = .worldHosted fee)
    (hErr : Transmuter.transmute ownerSilo fee = .error err) :
    billHostedAgentDay agent ownerSilo =
      .stoppedInsufficientFunds { agent with runState := .stopped } ownerSilo := by
  unfold billHostedAgentDay
  rw [hRun, hMode]
  dsimp only
  rw [hErr]

end Equanimity.Agents
