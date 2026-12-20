export type MobilePlatform = "web" | "ios" | "android";
export type NativeMobilePlatform = Exclude<MobilePlatform, "web">;

export interface MobileLifecycleCallbacks {
  readonly onResume: () => void;
  readonly onBackground: () => void;
  readonly onPushToken: (platform: NativeMobilePlatform, token: string) => void;
}

interface SafeAreaVar {
  readonly name: string;
  readonly value: string;
}

const SAFE_AREA_VARS: readonly SafeAreaVar[] = [
  { name: "--safe-area-inset-top", value: "env(safe-area-inset-top, 0px)" },
  { name: "--safe-area-inset-bottom", value: "env(safe-area-inset-bottom, 0px)" },
  { name: "--safe-area-inset-left", value: "env(safe-area-inset-left, 0px)" },
  { name: "--safe-area-inset-right", value: "env(safe-area-inset-right, 0px)" },
];

function isObjectRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function getProp(target: object, key: string): unknown {
  let cursor: object | null = target;
  while (cursor !== null) {
    const desc = Object.getOwnPropertyDescriptor(cursor, key);
    if (desc !== undefined) {
      if (typeof desc.get === "function") {
        try {
          return Reflect.apply(desc.get, target, []);
        } catch {
          return undefined;
        }
      }
      return desc.value;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return undefined;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isObjectRecord(value) && typeof getProp(value, "then") === "function";
}

function callSafe(fn: Function, thisArg: object, args: readonly unknown[]): unknown {
  try {
    return Reflect.apply(fn, thisArg, args);
  } catch {
    return undefined;
  }
}

function swallowRejection(value: unknown): void {
  if (isPromiseLike(value)) {
    Promise.resolve(value).catch(() => {
      // Ignore native bridge promise rejections during cleanup or backgrounding.
    });
  }
}

function getCapacitorObject(): object | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  const capacitor = getProp(globalThis, "Capacitor");
  return isObjectRecord(capacitor) ? capacitor : null;
}

function getCapacitorPlugin(pluginName: string): object | null {
  const capacitor = getCapacitorObject();
  if (capacitor === null) {
    return null;
  }
  const plugins = getProp(capacitor, "Plugins");
  if (!isObjectRecord(plugins)) {
    return null;
  }
  const plugin = getProp(plugins, pluginName);
  return isObjectRecord(plugin) ? plugin : null;
}

function removeListenerHandle(handle: unknown): void {
  if (!isObjectRecord(handle)) {
    return;
  }
  const removeFn = getProp(handle, "remove");
  if (typeof removeFn !== "function") {
    return;
  }
  swallowRejection(callSafe(removeFn, handle, []));
}

function parseMobilePlatform(value: unknown): MobilePlatform {
  if (value === "ios") {
    return "ios";
  }
  if (value === "android") {
    return "android";
  }
  return "web";
}

export class CapacitorBridge {
  private readonly callbacks: MobileLifecycleCallbacks;
  private readonly cleanups: Array<() => void> = [];
  private disposed = false;
  private lastIsActive: boolean | null = null;

  public constructor(callbacks: MobileLifecycleCallbacks) {
    this.callbacks = callbacks;
    this.applySafeAreaInsets();
    const nativeAppWired = this.wireAppStateListener();
    if (!nativeAppWired) {
      this.wireVisibilityFallback();
    }
    this.wirePushNotifications();
  }

  public getPlatform(): MobilePlatform {
    const capacitor = getCapacitorObject();
    if (capacitor === null) {
      return "web";
    }
    const getPlatformFn = getProp(capacitor, "getPlatform");
    if (typeof getPlatformFn !== "function") {
      return "web";
    }
    return parseMobilePlatform(callSafe(getPlatformFn, capacitor, []));
  }

  public isNative(): boolean {
    const platform = this.getPlatform();
    if (platform === "web") {
      return false;
    }
    const capacitor = getCapacitorObject();
    if (capacitor === null) {
      return false;
    }
    const isNativeFn = getProp(capacitor, "isNativePlatform");
    if (typeof isNativeFn === "function") {
      const result = callSafe(isNativeFn, capacitor, []);
      if (typeof result === "boolean") {
        return result;
      }
    }
    return true;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const pending = this.cleanups.splice(0, this.cleanups.length);
    for (const cleanup of pending) {
      cleanup();
    }
  }

  private getNativePlatform(): NativeMobilePlatform | null {
    if (!this.isNative()) {
      return null;
    }
    const platform = this.getPlatform();
    return platform === "web" ? null : platform;
  }

  private emitAppState(isActive: boolean): void {
    if (this.disposed || this.lastIsActive === isActive) {
      return;
    }
    this.lastIsActive = isActive;
    if (isActive) {
      this.callbacks.onResume();
    } else {
      this.callbacks.onBackground();
    }
  }

  private trackListenerHandle(maybeHandle: unknown): void {
    if (isPromiseLike(maybeHandle)) {
      Promise.resolve(maybeHandle).then(
        (resolvedHandle) => {
          if (this.disposed) {
            removeListenerHandle(resolvedHandle);
            return;
          }
          this.cleanups.push(() => {
            removeListenerHandle(resolvedHandle);
          });
        },
        () => {
          // Listener registration rejected; nothing to clean up.
        },
      );
      return;
    }
    if (isObjectRecord(maybeHandle)) {
      this.cleanups.push(() => {
        removeListenerHandle(maybeHandle);
      });
    }
  }

  private wireAppStateListener(): boolean {
    const appPlugin = getCapacitorPlugin("App");
    if (appPlugin === null) {
      return false;
    }
    const addListenerFn = getProp(appPlugin, "addListener");
    if (typeof addListenerFn !== "function") {
      return false;
    }
    const onAppStateChange = (state: unknown): void => {
      if (!isObjectRecord(state)) {
        return;
      }
      const isActive = getProp(state, "isActive");
      if (typeof isActive === "boolean") {
        this.emitAppState(isActive);
      }
    };
    const handle = callSafe(addListenerFn, appPlugin, ["appStateChange", onAppStateChange]);
    if (handle === undefined) {
      return false;
    }
    this.trackListenerHandle(handle);
    return true;
  }

  private wireVisibilityFallback(): void {
    if (typeof globalThis === "undefined") {
      return;
    }
    const doc = getProp(globalThis, "document");
    if (!isObjectRecord(doc)) {
      return;
    }
    const addEventListenerFn = getProp(doc, "addEventListener");
    const removeEventListenerFn = getProp(doc, "removeEventListener");
    if (typeof addEventListenerFn !== "function" || typeof removeEventListenerFn !== "function") {
      return;
    }
    const onVisibilityChange = (): void => {
      if (this.disposed) {
        return;
      }
      const visibilityState = getProp(doc, "visibilityState");
      if (visibilityState === "visible") {
        this.emitAppState(true);
      } else if (visibilityState === "hidden") {
        this.emitAppState(false);
      }
    };
    callSafe(addEventListenerFn, doc, ["visibilitychange", onVisibilityChange]);
    this.cleanups.push(() => {
      callSafe(removeEventListenerFn, doc, ["visibilitychange", onVisibilityChange]);
    });
  }

  private wirePushNotifications(): void {
    const nativePlatform = this.getNativePlatform();
    if (nativePlatform === null) {
      return;
    }
    const pushPlugin = getCapacitorPlugin("PushNotifications");
    if (pushPlugin === null) {
      return;
    }
    const addListenerFn = getProp(pushPlugin, "addListener");
    const requestPermissionsFn = getProp(pushPlugin, "requestPermissions");
    const registerFn = getProp(pushPlugin, "register");
    if (
      typeof addListenerFn !== "function" ||
      typeof requestPermissionsFn !== "function" ||
      typeof registerFn !== "function"
    ) {
      return;
    }

    const onRegistration = (tokenPayload: unknown): void => {
      if (this.disposed || !isObjectRecord(tokenPayload)) {
        return;
      }
      const tokenValue = getProp(tokenPayload, "value");
      if (typeof tokenValue === "string" && tokenValue.length > 0) {
        this.callbacks.onPushToken(nativePlatform, tokenValue);
      }
    };
    const handle = callSafe(addListenerFn, pushPlugin, ["registration", onRegistration]);
    this.trackListenerHandle(handle);

    const registerIfGranted = (permissionStatus: unknown): void => {
      if (this.disposed || !isObjectRecord(permissionStatus)) {
        return;
      }
      if (getProp(permissionStatus, "receive") === "granted") {
        swallowRejection(callSafe(registerFn, pushPlugin, []));
      }
    };

    const permissionResult = callSafe(requestPermissionsFn, pushPlugin, []);
    if (isPromiseLike(permissionResult)) {
      Promise.resolve(permissionResult).then(registerIfGranted, () => {
        // User or OS denied push permission request.
      });
    } else {
      registerIfGranted(permissionResult);
    }
  }

  private applySafeAreaInsets(): void {
    if (typeof globalThis === "undefined") {
      return;
    }
    const doc = getProp(globalThis, "document");
    if (!isObjectRecord(doc)) {
      return;
    }
    const docEl = getProp(doc, "documentElement");
    if (!isObjectRecord(docEl)) {
      return;
    }
    const style = getProp(docEl, "style");
    if (!isObjectRecord(style)) {
      return;
    }
    const setPropertyFn = getProp(style, "setProperty");
    if (typeof setPropertyFn !== "function") {
      return;
    }
    for (const entry of SAFE_AREA_VARS) {
      callSafe(setPropertyFn, style, [entry.name, entry.value]);
    }
  }
}
