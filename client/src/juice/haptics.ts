import type { JuiceEvent } from "../contracts";

export type HapticPattern =
  | "preview"
  | "strike"
  | "shatter"
  | "nescientThud"
  | "surge"
  | "volley"
  | "ember";

type CapacitorImpactStyle = "LIGHT" | "MEDIUM" | "HEAVY";

interface CapacitorHapticsPlugin {
  impact(options: { readonly style: CapacitorImpactStyle }): unknown;
}

interface HapticSpec {
  readonly style: CapacitorImpactStyle;
  readonly vibratePattern: readonly number[];
}

const HAPTIC_SPECS: Readonly<Record<HapticPattern, HapticSpec>> = {
  preview: { style: "LIGHT", vibratePattern: [12] },
  strike: { style: "HEAVY", vibratePattern: [28, 18, 16] },
  shatter: { style: "MEDIUM", vibratePattern: [18, 14, 12, 14, 24] },
  nescientThud: { style: "HEAVY", vibratePattern: [65] },
  surge: { style: "LIGHT", vibratePattern: [16, 20, 22] },
  volley: { style: "LIGHT", vibratePattern: [10, 28, 10, 28, 10, 28, 14] },
  ember: { style: "MEDIUM", vibratePattern: [14, 12, 20, 12, 12] },
};

function getProp(target: object, key: string): unknown {
  let cursor: object | null = target;
  while (cursor !== null) {
    const desc = Object.getOwnPropertyDescriptor(cursor, key);
    if (desc !== undefined) {
      return desc.value;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return undefined;
}

function isObjectRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isObjectRecord(value) && typeof getProp(value, "then") === "function";
}

function getCapacitorHaptics(): CapacitorHapticsPlugin | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  const capacitor = getProp(globalThis, "Capacitor");
  if (!isObjectRecord(capacitor)) {
    return null;
  }
  const plugins = getProp(capacitor, "Plugins");
  if (!isObjectRecord(plugins)) {
    return null;
  }
  const haptics = getProp(plugins, "Haptics");
  if (!isObjectRecord(haptics)) {
    return null;
  }
  const impactFn = getProp(haptics, "impact");
  if (typeof impactFn !== "function") {
    return null;
  }
  return {
    impact(options: { readonly style: CapacitorImpactStyle }): unknown {
      return Reflect.apply(impactFn, haptics, [options]);
    },
  };
}

function tryNavigatorVibrate(pattern: readonly number[]): boolean {
  if (typeof globalThis === "undefined") {
    return false;
  }
  const nav = getProp(globalThis, "navigator");
  if (!isObjectRecord(nav)) {
    return false;
  }
  const vibrateFn = getProp(nav, "vibrate");
  if (typeof vibrateFn !== "function") {
    return false;
  }
  try {
    const mutablePattern: number[] = pattern.slice();
    Reflect.apply(vibrateFn, nav, [mutablePattern]);
    return true;
  } catch {
    return false;
  }
}

export class HapticBridge {
  private enabled = true;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public trigger(kind: HapticPattern): void {
    if (!this.enabled) {
      return;
    }
    const spec = HAPTIC_SPECS[kind];
    const capHaptics = getCapacitorHaptics();
    if (capHaptics !== null) {
      try {
        const result = capHaptics.impact({ style: spec.style });
        if (isPromiseLike(result)) {
          Promise.resolve(result).catch(() => {
            // Fall back silently if native bridge rejects.
          });
        }
        return;
      } catch {
        // Fall through to Web Vibration API.
      }
    }
    tryNavigatorVibrate(spec.vibratePattern);
  }

  public preview(): void {
    this.trigger("preview");
  }

  public strike(): void {
    this.trigger("strike");
  }

  public stoneShatter(): void {
    this.trigger("shatter");
  }

  public nescientThud(): void {
    this.trigger("nescientThud");
  }

  public emit(event: JuiceEvent): void {
    switch (event.tag) {
      case "wandSurge":
        this.trigger("surge");
        break;
      case "bowVolley":
        this.trigger("volley");
        break;
      case "gloveEmber":
        this.trigger("ember");
        break;
      case "swordStrike":
        this.trigger("strike");
        break;
      case "nescientMove":
        this.trigger("nescientThud");
        break;
      case "stoneShatter":
        this.trigger("shatter");
        break;
    }
  }
}
