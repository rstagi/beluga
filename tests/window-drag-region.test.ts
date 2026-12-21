import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join('packages', 'mac', 'src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(css|tsx?)$/.test(e.name) ? [p] : [];
  });
}

describe('the window title areas', () => {
  // WebView2 turns an app-region: drag area into the window's title bar, which takes every click
  // in it; on some Windows PCs the no-drag holes failed and the title-bar buttons went dead.
  // Dragging is Tauri's script reading data-tauri-drag-region, on every platform.
  it('never marks an area as the title bar through CSS app-region', () => {
    const offenders = files(SRC).filter((f) => /app-region|AppRegion/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  // A menu opened by a plain (main-thread) command stays open inside WebView2's handler for the
  // page's call; after that the page's calls stop arriving, so the window's buttons and drag die.
  it('opens the app menu from an async command', () => {
    const ctl = readFileSync(path.join('packages', 'mac', 'src-tauri', 'src', 'window_ctl.rs'), 'utf8');
    expect(ctl).toMatch(/#\[tauri::command\]\s*pub async fn popup_app_menu\(/);
  });

  // An open Radix menu or dialog sets pointer-events: none on <body>; the window's own buttons
  // (Windows) inherited it, and Minimize and Close did nothing until the menu was gone.
  it('keeps the window buttons clickable while a menu or dialog is open', () => {
    const css = readFileSync(path.join(SRC, 'layout', 'WindowControls.module.css'), 'utf8');
    const controls = /\.controls\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(controls).toMatch(/pointer-events:\s*auto/);
    const tsx = readFileSync(path.join(SRC, 'layout', 'WindowControls.tsx'), 'utf8');
    expect(tsx).toMatch(/className=\{s\.controls\}\s+onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/);
  });
});
