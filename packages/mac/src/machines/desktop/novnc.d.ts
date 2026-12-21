// noVNC (MPL-2.0, THIRD_PARTY_NOTICES.md) ships no types: the part of RFB this app uses.
declare module '@novnc/novnc' {
  export interface RfbOptions {
    readonly credentials?: { readonly password?: string; readonly username?: string };
    readonly shared?: boolean;
    readonly wsProtocols?: readonly string[];
  }
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RfbOptions);
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    clipViewport: boolean;
    focusOnClick: boolean;
    showDotCursor: boolean;
    background: string;
    qualityLevel: number;
    compressionLevel: number;
    disconnect(): void;
    sendCredentials(credentials: { password?: string }): void;
    sendCtrlAltDel(): void;
    clipboardPasteFrom(text: string): void;
    focus(): void;
    blur(): void;
  }
}
