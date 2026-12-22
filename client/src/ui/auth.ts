/**
 * WebAuthn Passkey Public-Key Authentication Modal (`client/src/ui/auth.ts`).
 * Styled in PERMITTED // RIXIM obsidian-void sharp-corner monospace aesthetic.
 */

export interface AuthSession {
  readonly token: string;
  readonly playerId: number;
  readonly username: string;
  readonly kind: "human" | "externalAgent";
}

export interface PasskeyModalOptions {
  readonly onAuthenticated: (session: AuthSession) => void;
  readonly onSignOut: () => void;
}

const AUTH_STYLE_ID = "eq-passkey-modal-styles";

const AUTH_CSS = `
.eq-auth-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(5, 5, 7, 0.82);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: #EAE8E1;
  font-size: 11px;
  line-height: 1.4;
}

.eq-auth-backdrop[hidden] {
  display: none !important;
}

.eq-auth-modal {
  width: 100%;
  max-width: 390px;
  background: #0C0D10;
  border: 1px solid #474B52;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.eq-auth-modal *,
.eq-auth-modal *::before,
.eq-auth-modal *::after {
  box-sizing: border-box;
}

.eq-auth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: #14161B;
  border-bottom: 1px solid #232730;
}

.eq-auth-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #00E5FF;
}

.eq-auth-close {
  min-width: 28px;
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid #232730;
  background: #0C0D10;
  color: #8E939E;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}

.eq-auth-close:hover {
  border-color: #EAE8E1;
  color: #EAE8E1;
}

.eq-auth-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}

.eq-auth-current {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border: 1px solid #232730;
  background: #050507;
}

.eq-auth-label {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #5E636E;
}

.eq-auth-identity {
  font-size: 12px;
  font-weight: 700;
  color: #39FF88;
}

.eq-auth-input {
  width: 100%;
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid #474B52;
  background: #050507;
  color: #EAE8E1;
  font-family: inherit;
  font-size: 12px;
}

.eq-auth-input:focus {
  outline: 1px solid #00E5FF;
  border-color: #00E5FF;
}

.eq-auth-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.eq-auth-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid #474B52;
  background: #14161B;
  color: #EAE8E1;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
}

.eq-auth-btn:hover:not(:disabled) {
  background: #EAE8E1;
  color: #050507;
}

.eq-auth-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.eq-auth-btn-primary {
  border-color: #00E5FF;
  background: #00E5FF;
  color: #050507;
}

.eq-auth-btn-primary:hover:not(:disabled) {
  background: #EAE8E1;
  border-color: #EAE8E1;
  color: #050507;
}

.eq-auth-btn-danger {
  border-color: #FF2A2A;
  background: #18080A;
  color: #FF2A2A;
}

.eq-auth-btn-danger:hover:not(:disabled) {
  background: #FF2A2A;
  color: #050507;
}

.eq-auth-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #5E636E;
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.eq-auth-divider::before,
.eq-auth-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: #232730;
}

.eq-auth-status {
  min-height: 18px;
  padding: 6px 8px;
  border: 1px solid #232730;
  background: #050507;
  font-size: 10px;
  color: #8E939E;
  overflow-wrap: anywhere;
}

.eq-auth-status[data-tone="ok"] {
  border-color: #39FF88;
  color: #39FF88;
}

.eq-auth-status[data-tone="err"] {
  border-color: #FF2A2A;
  background: #18080A;
  color: #FF2A2A;
}

@media (max-width: 768px) {
  .eq-auth-btn,
  .eq-auth-input {
    min-height: 44px;
  }
}
`;

function ensureAuthStyles(): void {
  if (document.getElementById(AUTH_STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = AUTH_STYLE_ID;
  style.textContent = AUTH_CSS;
  document.head.appendChild(style);
}

function base64UrlToBytes(b64: string): Uint8Array {
  const padded = b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

interface RegisterOptionsPayload {
  readonly challenge: string;
  readonly rp: { readonly name: string; readonly id: string };
  readonly user: { readonly id: string; readonly name: string; readonly displayName: string };
  readonly pubKeyCredParams: readonly { readonly type: "public-key"; readonly alg: number }[];
  readonly authenticatorSelection?: AuthenticatorSelectionCriteria;
  readonly timeout?: number;
  readonly attestation?: AttestationConveyancePreference;
}

interface LoginOptionsPayload {
  readonly challenge: string;
  readonly rpId: string;
  readonly allowCredentials?: readonly { readonly type: "public-key"; readonly id: string }[];
  readonly userVerification?: UserVerificationRequirement;
  readonly timeout?: number;
}

export class PasskeyAuthModal {
  readonly element: HTMLDivElement;

  private readonly identityEl: HTMLDivElement;
  private readonly usernameInput: HTMLInputElement;
  private readonly registerBtn: HTMLButtonElement;
  private readonly loginBtn: HTMLButtonElement;
  private readonly statusEl: HTMLDivElement;
  private readonly onAuthenticated: (session: AuthSession) => void;
  private readonly onSignOut: () => void;
  private busy = false;

  constructor(options: PasskeyModalOptions) {
    ensureAuthStyles();
    this.onAuthenticated = options.onAuthenticated;
    this.onSignOut = options.onSignOut;

    this.element = document.createElement("div");
    this.element.className = "eq-auth-backdrop";
    this.element.hidden = true;
    this.element.setAttribute("role", "dialog");
    this.element.setAttribute("aria-modal", "true");
    this.element.setAttribute("aria-label", "Passkey identity");
    this.element.addEventListener("click", (ev) => {
      if (ev.target === this.element) {
        this.close();
      }
    });

    const modal = document.createElement("div");
    modal.className = "eq-auth-modal";

    const head = document.createElement("div");
    head.className = "eq-auth-head";
    const title = document.createElement("h3");
    title.className = "eq-auth-title";
    title.textContent = "Identity // WebAuthn Passkey";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "eq-auth-close";
    closeBtn.textContent = "✕";
    closeBtn.setAttribute("aria-label", "Close passkey modal");
    closeBtn.addEventListener("click", () => this.close());
    head.appendChild(title);
    head.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "eq-auth-body";

    const currentBox = document.createElement("div");
    currentBox.className = "eq-auth-current";
    const curLbl = document.createElement("span");
    curLbl.className = "eq-auth-label";
    curLbl.textContent = "Active Session";
    this.identityEl = document.createElement("div");
    this.identityEl.className = "eq-auth-identity";
    this.identityEl.textContent = "#1 DEV-P1 · HUMAN";
    currentBox.appendChild(curLbl);
    currentBox.appendChild(this.identityEl);

    const inputWrap = document.createElement("div");
    inputWrap.style.display = "flex";
    inputWrap.style.flexDirection = "column";
    inputWrap.style.gap = "4px";
    const userLbl = document.createElement("label");
    userLbl.className = "eq-auth-label";
    userLbl.htmlFor = "eq-passkey-username";
    userLbl.textContent = "Commander Callsign (for Register or targeted Sign-In)";
    this.usernameInput = document.createElement("input");
    this.usernameInput.id = "eq-passkey-username";
    this.usernameInput.type = "text";
    this.usernameInput.className = "eq-auth-input";
    this.usernameInput.placeholder = "e.g. RIXIM_ALPHA";
    this.usernameInput.autocomplete = "username webauthn";
    inputWrap.appendChild(userLbl);
    inputWrap.appendChild(this.usernameInput);

    const actions = document.createElement("div");
    actions.className = "eq-auth-actions";

    this.registerBtn = document.createElement("button");
    this.registerBtn.type = "button";
    this.registerBtn.className = "eq-auth-btn eq-auth-btn-primary";
    this.registerBtn.textContent = "Register Passkey";
    this.registerBtn.addEventListener("click", () => {
      void this.handleRegister();
    });

    this.loginBtn = document.createElement("button");
    this.loginBtn.type = "button";
    this.loginBtn.className = "eq-auth-btn";
    this.loginBtn.textContent = "Sign In Passkey";
    this.loginBtn.addEventListener("click", () => {
      void this.handleLogin();
    });

    actions.appendChild(this.registerBtn);
    actions.appendChild(this.loginBtn);

    const divider = document.createElement("div");
    divider.className = "eq-auth-divider";
    divider.textContent = "Quick Dev Accounts";

    const devRow = document.createElement("div");
    devRow.className = "eq-auth-actions";
    const dev1Btn = document.createElement("button");
    dev1Btn.type = "button";
    dev1Btn.className = "eq-auth-btn";
    dev1Btn.textContent = "Use DEV-P1 (#1)";
    dev1Btn.addEventListener("click", () => {
      void this.switchToToken("dev-p1");
    });

    const dev2Btn = document.createElement("button");
    dev2Btn.type = "button";
    dev2Btn.className = "eq-auth-btn";
    dev2Btn.textContent = "Use DEV-P2 (#2)";
    dev2Btn.addEventListener("click", () => {
      void this.switchToToken("dev-p2");
    });
    devRow.appendChild(dev1Btn);
    devRow.appendChild(dev2Btn);

    const signOutBtn = document.createElement("button");
    signOutBtn.type = "button";
    signOutBtn.className = "eq-auth-btn eq-auth-btn-danger";
    signOutBtn.textContent = "Clear Saved Session (Reset to DEV-P1)";
    signOutBtn.addEventListener("click", () => {
      this.onSignOut();
      this.setStatus("Session cleared. Reconnected as DEV-P1.", "ok");
    });

    this.statusEl = document.createElement("div");
    this.statusEl.className = "eq-auth-status";
    this.statusEl.textContent = "Identity bound to P-256 public key (ES256).";

    body.appendChild(currentBox);
    body.appendChild(inputWrap);
    body.appendChild(actions);
    body.appendChild(divider);
    body.appendChild(devRow);
    body.appendChild(signOutBtn);
    body.appendChild(this.statusEl);

    modal.appendChild(head);
    modal.appendChild(body);
    this.element.appendChild(modal);
  }

  open(current: AuthSession): void {
    this.updateSessionDisplay(current);
    this.element.hidden = false;
    this.usernameInput.focus();
  }

  close(): void {
    this.element.hidden = true;
  }

  updateSessionDisplay(session: AuthSession): void {
    this.identityEl.textContent = `#${session.playerId} ${session.username} · ${session.kind.toUpperCase()}`;
  }

  private setBusy(flag: boolean): void {
    this.busy = flag;
    this.registerBtn.disabled = flag;
    this.loginBtn.disabled = flag;
  }

  private setStatus(msg: string, tone: "idle" | "ok" | "err"): void {
    this.statusEl.textContent = msg;
    this.statusEl.dataset["tone"] = tone;
  }

  private async switchToToken(token: string): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const resp = await fetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json()) as {
        playerId?: number;
        username?: string;
        kind?: "human" | "externalAgent";
        error?: string;
      };
      if (!resp.ok || data.playerId === undefined) {
        this.setStatus(data.error ?? "Failed to authenticate dev token", "err");
        return;
      }
      const session: AuthSession = {
        token,
        playerId: data.playerId,
        username: data.username ?? `Player #${data.playerId}`,
        kind: data.kind ?? "human",
      };
      this.updateSessionDisplay(session);
      this.setStatus(`Switched to #${session.playerId} ${session.username}.`, "ok");
      this.onAuthenticated(session);
      this.close();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : "Network error", "err");
    } finally {
      this.setBusy(false);
    }
  }

  private async handleRegister(): Promise<void> {
    if (this.busy) return;
    const username = this.usernameInput.value.trim();
    if (username.length === 0) {
      this.setStatus("Enter a Commander Callsign to register a Passkey.", "err");
      return;
    }
    if (typeof window.PublicKeyCredential === "undefined" || !navigator.credentials) {
      this.setStatus(
        "WebAuthn Passkeys require HTTPS or localhost in a Passkey-capable browser.",
        "err",
      );
      return;
    }

    this.setBusy(true);
    this.setStatus("Requesting WebAuthn registration challenge...", "idle");
    try {
      const optResp = await fetch("/api/auth/register/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const optData = (await optResp.json()) as RegisterOptionsPayload & { error?: string };
      if (!optResp.ok) {
        this.setStatus(optData.error ?? "Failed to start Passkey registration", "err");
        return;
      }

      this.setStatus("Confirm Passkey creation on your device...", "idle");
      const createPublicKey: PublicKeyCredentialCreationOptions = {
        challenge: toArrayBuffer(base64UrlToBytes(optData.challenge)),
        rp: optData.rp,
        user: {
          id: toArrayBuffer(base64UrlToBytes(optData.user.id)),
          name: optData.user.name,
          displayName: optData.user.displayName,
        },
        pubKeyCredParams: optData.pubKeyCredParams.map((p) => ({
          type: p.type,
          alg: p.alg,
        })),
        timeout: optData.timeout ?? 60_000,
        attestation: optData.attestation ?? "none",
      };
      if (optData.authenticatorSelection !== undefined) {
        createPublicKey.authenticatorSelection = optData.authenticatorSelection;
      }
      const cred = (await navigator.credentials.create({
        publicKey: createPublicKey,
      })) as PublicKeyCredential | null;

      if (cred === null) {
        this.setStatus("Passkey creation cancelled.", "err");
        return;
      }

      const attResp = cred.response as AuthenticatorAttestationResponse;
      const publicKeyBuf =
        typeof attResp.getPublicKey === "function" ? attResp.getPublicKey() : null;
      const authDataBuf =
        typeof attResp.getAuthenticatorData === "function"
          ? attResp.getAuthenticatorData()
          : null;

      this.setStatus("Verifying P-256 public key with server...", "idle");
      const verifyResp = await fetch("/api/auth/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          credentialId: bytesToBase64Url(cred.rawId),
          clientDataJSON: bytesToBase64Url(attResp.clientDataJSON),
          authenticatorData: authDataBuf !== null ? bytesToBase64Url(authDataBuf) : undefined,
          publicKeySpki: publicKeyBuf !== null ? bytesToBase64Url(publicKeyBuf) : undefined,
          attestationObject: bytesToBase64Url(attResp.attestationObject),
        }),
      });
      const verifyData = (await verifyResp.json()) as Partial<AuthSession> & {
        ok?: boolean;
        error?: string;
      };
      if (!verifyResp.ok || !verifyData.ok || !verifyData.token || verifyData.playerId === undefined) {
        this.setStatus(verifyData.error ?? "Passkey registration verification failed", "err");
        return;
      }

      const session: AuthSession = {
        token: verifyData.token,
        playerId: verifyData.playerId,
        username: verifyData.username ?? username,
        kind: verifyData.kind ?? "human",
      };
      this.updateSessionDisplay(session);
      this.setStatus(`Registered #${session.playerId} ${session.username}!`, "ok");
      this.onAuthenticated(session);
      this.close();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : "Passkey registration failed", "err");
    } finally {
      this.setBusy(false);
    }
  }

  private async handleLogin(): Promise<void> {
    if (this.busy) return;
    if (typeof window.PublicKeyCredential === "undefined" || !navigator.credentials) {
      this.setStatus(
        "WebAuthn Passkeys require HTTPS or localhost in a Passkey-capable browser.",
        "err",
      );
      return;
    }

    const username = this.usernameInput.value.trim();
    this.setBusy(true);
    this.setStatus("Requesting WebAuthn login challenge...", "idle");
    try {
      const optResp = await fetch("/api/auth/login/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(username.length > 0 ? { username } : {}),
      });
      const optData = (await optResp.json()) as LoginOptionsPayload & { error?: string };
      if (!optResp.ok) {
        this.setStatus(optData.error ?? "Failed to start Passkey login", "err");
        return;
      }

      this.setStatus("Verify Passkey on your device...", "idle");
      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge: toArrayBuffer(base64UrlToBytes(optData.challenge)),
          rpId: optData.rpId,
          allowCredentials: (optData.allowCredentials ?? []).map((c) => ({
            type: c.type,
            id: toArrayBuffer(base64UrlToBytes(c.id)),
          })),
          userVerification: optData.userVerification ?? "preferred",
          timeout: optData.timeout ?? 60_000,
        },
      })) as PublicKeyCredential | null;

      if (cred === null) {
        this.setStatus("Passkey sign-in cancelled.", "err");
        return;
      }

      const assertResp = cred.response as AuthenticatorAssertionResponse;
      this.setStatus("Verifying P-256 ECDSA signature...", "idle");
      const verifyResp = await fetch("/api/auth/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          credentialId: bytesToBase64Url(cred.rawId),
          clientDataJSON: bytesToBase64Url(assertResp.clientDataJSON),
          authenticatorData: bytesToBase64Url(assertResp.authenticatorData),
          signature: bytesToBase64Url(assertResp.signature),
        }),
      });
      const verifyData = (await verifyResp.json()) as Partial<AuthSession> & {
        ok?: boolean;
        error?: string;
      };
      if (!verifyResp.ok || !verifyData.ok || !verifyData.token || verifyData.playerId === undefined) {
        this.setStatus(verifyData.error ?? "Passkey verification failed", "err");
        return;
      }

      const session: AuthSession = {
        token: verifyData.token,
        playerId: verifyData.playerId,
        username: verifyData.username ?? `Player #${verifyData.playerId}`,
        kind: verifyData.kind ?? "human",
      };
      this.updateSessionDisplay(session);
      this.setStatus(`Signed in as #${session.playerId} ${session.username}!`, "ok");
      this.onAuthenticated(session);
      this.close();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : "Passkey sign-in failed", "err");
    } finally {
      this.setBusy(false);
    }
  }
}
