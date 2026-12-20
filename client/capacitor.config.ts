export type StatusBarStyle = "DARK" | "LIGHT" | "DEFAULT";
export type KeyboardResizeMode = "body" | "ionic" | "native" | "none";
export type PushPresentationOption = "badge" | "sound" | "alert";

export interface CapacitorConfigShape {
  readonly appId: string;
  readonly appName: string;
  readonly webDir: string;
  readonly backgroundColor?: string;
  readonly server?: {
    readonly androidScheme?: "https" | "http";
    readonly iosScheme?: string;
    readonly hostname?: string;
    readonly cleartext?: boolean;
  };
  readonly android?: {
    readonly allowMixedContent?: boolean;
    readonly captureInput?: boolean;
    readonly webContentsDebuggingEnabled?: boolean;
    readonly backgroundColor?: string;
  };
  readonly ios?: {
    readonly contentInset?: "automatic" | "scrollableAxes" | "never" | "always";
    readonly preferredContentMode?: "recommended" | "mobile" | "desktop";
    readonly scrollEnabled?: boolean;
    readonly backgroundColor?: string;
    readonly limitsNavigationsToAppBoundDomains?: boolean;
  };
  readonly plugins?: {
    readonly StatusBar?: {
      readonly style?: StatusBarStyle;
      readonly backgroundColor?: string;
      readonly overlaysWebView?: boolean;
    };
    readonly Keyboard?: {
      readonly resize?: KeyboardResizeMode;
      readonly resizeOnFullScreen?: boolean;
      readonly style?: StatusBarStyle;
    };
    readonly PushNotifications?: {
      readonly presentationOptions?: readonly PushPresentationOption[];
    };
  };
}

const config: CapacitorConfigShape = {
  appId: "com.equanimity.bteq",
  appName: "Equanimity",
  webDir: "dist",
  backgroundColor: "#0f141c",
  server: {
    androidScheme: "https",
    iosScheme: "capacitor",
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    backgroundColor: "#0f141c",
  },
  ios: {
    contentInset: "never",
    preferredContentMode: "mobile",
    scrollEnabled: false,
    backgroundColor: "#0f141c",
    limitsNavigationsToAppBoundDomains: true,
  },
  plugins: {
    StatusBar: {
      style: "DARK",
      backgroundColor: "#0f141c",
      overlaysWebView: true,
    },
    Keyboard: {
      resize: "body",
      resizeOnFullScreen: true,
      style: "DARK",
    },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },
};

export default config;
