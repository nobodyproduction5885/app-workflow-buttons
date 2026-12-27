export type ButtonContextType = "global" | "app" | "window";

export interface GlobalContext {
  type: "global";
}

export interface AppContext {
  type: "app";
  match: {
    processName?: string;
    processPathContains?: string;
  };
}

export interface WindowContext {
  type: "window";
  match: {
    processName?: string;
    titleContains?: string;
    classNameContains?: string;
  };
}

export type ButtonContext = GlobalContext | AppContext | WindowContext;
