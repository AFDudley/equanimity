import Equanimity.Types.Values

/-!
  Deterministic BTEQ 2.5 game-time calendar, world clock, and battle ply timer
  (`Equanimity.Clock`).

  Calendar ratios (BTEQ 2.5 pp. 3–4, reconciling the 4 elemental seasons per year):
  - `1 game day        =   4 real minutes =     240_000 ms`
  - `1 game week       =   6 game days    =   1_440_000 ms` (24 real min)
  - `1 game month      =   5 game weeks   =   7_200_000 ms` (2 real hours, 30 game days)
  - `1 game season     =   3 game months  =  21_600_000 ms` (6 real hours = 360 min, 90 game days)
  - `1 game year       =   4 game seasons =  86_400_000 ms` (24 real hours = 1440 min, 360 game days)
  - `1 game generation =  14 game years   = 1_209_600_000 ms` (14 real days, 5040 game days)

  Note: BTEQ 2.5 p. 3 writes `360 minutes` alongside `8 Hours` for one 3-month season;
  `360 minutes = 6 real hours`, giving exact integer subdivision across all 4 elemental seasons.
-/

namespace Equanimity.Clock

open Equanimity.Types.Values

/-- Real milliseconds per game day (4 real minutes). -/
def msPerDay : Nat := 240000

/-- Game days per game week. -/
def daysPerWeek : Nat := 6

/-- Real milliseconds per game week (24 real minutes). -/
def msPerWeek : Nat := 1440000

/-- Game weeks per game month. -/
def weeksPerMonth : Nat := 5

/-- Game days per game month. -/
def daysPerMonth : Nat := 30

/-- Real milliseconds per game month (2 real hours). -/
def msPerMonth : Nat := 7200000

/-- Game months per game season. -/
def monthsPerSeason : Nat := 3

/-- Game days per game season. -/
def daysPerSeason : Nat := 90

/-- Real milliseconds per game season (6 real hours = 360 real minutes). -/
def msPerSeason : Nat := 21600000

/-- Elemental seasons per game year. -/
def seasonsPerYear : Nat := 4

/-- Game days per game year. -/
def daysPerYear : Nat := 360

/-- Real milliseconds per game year (24 real hours = 1440 real minutes). -/
def msPerYear : Nat := 86400000

/-- Game years per game generation. -/
def yearsPerGeneration : Nat := 14

/-- Game days per game generation. -/
def daysPerGeneration : Nat := 5040

/-- Real milliseconds per game generation (14 real days). -/
def msPerGeneration : Nat := 1209600000

/-- Real milliseconds allowed per single battle action (1 real minute; 2 minutes per ply). -/
def msPerActionTimeout : Nat := 60000

/-- Real milliseconds allowed for a full 2-action battle ply (2 real minutes). -/
def msPerPlyTimeout : Nat := 120000

/-- Game-day interval between feeding days. -/
def feedingIntervalDays : Nat := 60

/-- Concept: Every Season is one of the four cyclic elemental seasons in EFWI order. -/
inductive Season where
  | earth
  | fire
  | wind
  | ice
  deriving Repr, BEq, DecidableEq

namespace Season

/-- Canonical cyclic index in `0..3` matching `EFWI` order. -/
def toIdx : Season → Nat
  | .earth => 0
  | .fire  => 1
  | .wind  => 2
  | .ice   => 3

private def seasonCycle : Array Season :=
  #[.earth, .fire, .wind, .ice]

/-- Map any natural number modulo 4 to its cyclic `EFWI` season. -/
def ofMod4 (n : Nat) : Season :=
  seasonCycle[n % 4]'(by have := Nat.mod_lt n (by decide : 0 < 4); exact this)

theorem toIdx_ofMod4 (n : Nat) : (ofMod4 n).toIdx = n % 4 := by
  have hcheck : ∀ r (hr : r < 4), (seasonCycle[r]'hr).toIdx = r := by
    intro r hr
    match r with
    | 0 | 1 | 2 | 3 => rfl
    | k + 4 => omega
  exact hcheck (n % 4) (Nat.mod_lt n (by decide))

end Season

/-- Concept: Every ClockError is a rejection reason when a timestamp precedes its reference start. -/
inductive ClockError where
  | beforeWorldStart
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WorldClock is an ordered pair of world-start and current timestamps. -/
structure WorldClock where
  dob     : Timestamp
  current : Timestamp
  ordered : dob.millis ≤ current.millis
  deriving Repr, DecidableEq

instance : BEq WorldClock := ⟨fun a b => a.dob == b.dob && a.current == b.current⟩

/-- Concept: Every CalendarDate is a decomposed game-time calendar coordinate derived from elapsed days. -/
structure CalendarDate where
  generation    : ActionCount
  yearInGen     : ElemVal
  season        : Season
  monthInSeason : ElemVal
  weekInMonth   : ElemVal
  dayInWeek     : ElemVal
  totalDays     : ActionCount
  deriving Repr, BEq, DecidableEq

/-- Concept: Every GenerationStatus is the remaining duration or completion state of the first generation. -/
inductive GenerationStatus where
  | active (remainingMs : Timestamp)
  | elapsed
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PlyTimerStatus is the remaining action budget or missed-action penalty for a battle ply. -/
inductive PlyTimerStatus where
  | inTime (remainingMs : Timestamp)
  | actionTimedOut (missedActions : ElemVal)
  deriving Repr, BEq, DecidableEq

namespace WorldClock

/-- Construct a `WorldClock` when `current` is not before `dob`. -/
def create (dob current : Timestamp) : Except ClockError WorldClock :=
  if h : dob.millis ≤ current.millis then
    .ok ⟨dob, current, h⟩
  else
    .error .beforeWorldStart

/-- Advance a `WorldClock` to a non-earlier timestamp `next`. -/
def advance (c : WorldClock) (next : Timestamp) : Except ClockError WorldClock :=
  if h : c.current.millis ≤ next.millis then
    .ok ⟨c.dob, next, Nat.le_trans c.ordered h⟩
  else
    .error .beforeWorldStart

/-- Real milliseconds elapsed since world start. -/
def elapsedMs (c : WorldClock) : Timestamp :=
  Timestamp.ofProof (c.current.millis - c.dob.millis) (by
    have hcur := c.current.valid
    omega)

/-- Derive the exact `CalendarDate` purely from `current.millis - dob.millis`. -/
def calendar (c : WorldClock) : CalendarDate :=
  let totalDaysNat := (c.current.millis - c.dob.millis) / msPerDay
  let genNat := totalDaysNat / daysPerGeneration
  let yearNat := (totalDaysNat / daysPerYear) % yearsPerGeneration
  let seasonVal := Season.ofMod4 (totalDaysNat / daysPerSeason)
  let monthNat := (totalDaysNat / daysPerMonth) % monthsPerSeason
  let weekNat := (totalDaysNat / daysPerWeek) % weeksPerMonth
  let dayNat := totalDaysNat % daysPerWeek
  have hcur := c.current.valid
  have hTotalBound : totalDaysNat ≤ maxEntityId := by
    change (c.current.millis - c.dob.millis) / 240000 ≤ 1000000000
    unfold maxTimestampMs at hcur
    omega
  have hGenBound : genNat ≤ maxEntityId := by
    change totalDaysNat / 5040 ≤ 1000000000
    unfold maxEntityId at hTotalBound
    omega
  have hYearBound : yearNat ≤ maxElemVal := by
    change (totalDaysNat / 360) % 14 ≤ 255
    omega
  have hMonthBound : monthNat ≤ maxElemVal := by
    change (totalDaysNat / 30) % 3 ≤ 255
    omega
  have hWeekBound : weekNat ≤ maxElemVal := by
    change (totalDaysNat / 6) % 5 ≤ 255
    omega
  have hDayBound : dayNat ≤ maxElemVal := by
    change totalDaysNat % 6 ≤ 255
    omega
  { generation    := ActionCount.ofProof genNat hGenBound
  , yearInGen     := ElemVal.ofProof yearNat hYearBound
  , season        := seasonVal
  , monthInSeason := ElemVal.ofProof monthNat hMonthBound
  , weekInMonth   := ElemVal.ofProof weekNat hWeekBound
  , dayInWeek     := ElemVal.ofProof dayNat hDayBound
  , totalDays     := ActionCount.ofProof totalDaysNat hTotalBound
  }

/-- Determine whether the initial 14-day generation is still active or has elapsed. -/
def generationStatus (c : WorldClock) : GenerationStatus :=
  let elapsed := c.current.millis - c.dob.millis
  if h : elapsed < msPerGeneration then
    .active (Timestamp.ofProof (msPerGeneration - elapsed) (by
      change 1209600000 - elapsed ≤ 4102444800000
      omega))
  else
    .elapsed

/-- Whole game years elapsed between `dob` and `now` (0 if `now` precedes `dob`). -/
def elapsedGameYears (dob now : Timestamp) : ActionCount :=
  ActionCount.ofProof ((now.millis - dob.millis) / msPerYear) (by
    have hnow := now.valid
    change (now.millis - dob.millis) / 86400000 ≤ 1000000000
    unfold maxTimestampMs at hnow
    omega)

/-- Return `true` on strictly positive multiples of 60 game days (feeding days). -/
def isFeedingDay (c : WorldClock) : Bool :=
  let d := c.calendar.totalDays.val
  d > 0 && d % feedingIntervalDays == 0

end WorldClock

/-- Evaluate the battle ply action timer from `plyStart` to `now`. -/
def checkPlyTimer (plyStart now : Timestamp) : Except ClockError PlyTimerStatus :=
  if _ : plyStart.millis ≤ now.millis then
    let elapsed := now.millis - plyStart.millis
    if h1 : elapsed < msPerActionTimeout then
      .ok (.inTime (Timestamp.ofProof (msPerActionTimeout - elapsed) (by
        change 60000 - elapsed ≤ 4102444800000
        omega)))
    else if _ : elapsed < msPerPlyTimeout then
      .ok (.actionTimedOut ElemVal.one)
    else
      .ok (.actionTimedOut (ElemVal.ofProof 2 (by decide)))
  else
    .error .beforeWorldStart

/-- Enforces: INV-CLK-01 -/
theorem calendar_totalDays_monotone
    (c1 c2 : WorldClock)
    (hdob : c1.dob = c2.dob)
    (hle : c1.current.millis ≤ c2.current.millis) :
    (c1.calendar).totalDays.val ≤ (c2.calendar).totalDays.val := by
  simp only [WorldClock.calendar, ActionCount.ofProof, hdob]
  exact Nat.div_le_div_right (Nat.sub_le_sub_right hle c2.dob.millis)

/-- Enforces: INV-CLK-02 -/
theorem calendar_bounds (c : WorldClock) :
    let cal := c.calendar
    cal.yearInGen.val < yearsPerGeneration ∧
    cal.monthInSeason.val < monthsPerSeason ∧
    cal.weekInMonth.val < weeksPerMonth ∧
    cal.dayInWeek.val < daysPerWeek ∧
    cal.dayInWeek.val + daysPerWeek *
      (cal.weekInMonth.val + weeksPerMonth *
        (cal.monthInSeason.val + monthsPerSeason *
          (cal.season.toIdx + seasonsPerYear *
            (cal.yearInGen.val + yearsPerGeneration * cal.generation.val)))) =
    cal.totalDays.val := by
  dsimp only
  simp only [WorldClock.calendar, ActionCount.ofProof, ElemVal.ofProof_val,
    Season.toIdx_ofMod4]
  unfold daysPerGeneration daysPerYear daysPerSeason daysPerMonth daysPerWeek
    yearsPerGeneration seasonsPerYear monthsPerSeason weeksPerMonth
  refine ⟨by omega, by omega, by omega, by omega, by omega⟩

end Equanimity.Clock
