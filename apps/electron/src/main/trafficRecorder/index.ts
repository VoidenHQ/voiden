/**
 * Main-process wiring for the traffic recorder: one recorder instance for the
 * app, exposed over IPC under `trafficRecorder:*` so the renderer screen and
 * the `.void` exporter can drive it. The recorder keeps recording while the
 * tab is closed and stops when the app quits.
 */

import { app, ipcMain, BrowserWindow } from "electron";
import path from "node:path";
import type { RecordedExchange, TrafficRecorderStartOptions, TrafficRecorderStatus } from "../../shared/trafficRecorder";
import { TrafficRecorder } from "./server";

let recorder: TrafficRecorder | null = null;

function notify(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

export function getTrafficRecorder(): TrafficRecorder {
  if (!recorder) {
    recorder = new TrafficRecorder(
      {
        onExchange: (entry) => notify("trafficRecorder:exchange", entry),
        onStatus: (status) => notify("trafficRecorder:status", status),
      },
      path.join(app.getPath("userData"), "traffic-recorder"),
    );
  }
  return recorder;
}

export async function stopTrafficRecorder(): Promise<void> {
  if (!recorder) return;
  await recorder.stop();
}

export function registerTrafficRecorderIpcHandlers(): void {
  const r = getTrafficRecorder();

  ipcMain.handle("trafficRecorder:getState", async () => ({
    status: r.getStatus(),
    exchanges: r.getExchanges(),
  }));

  ipcMain.handle("trafficRecorder:start", async (_event, options: TrafficRecorderStartOptions) => {
    const status = await r.start(options ?? {});
    return { status, exchanges: r.getExchanges() };
  });

  ipcMain.handle("trafficRecorder:stop", async () => {
    const status = await r.stop();
    return { status };
  });

  ipcMain.handle("trafficRecorder:clear", async () => {
    r.clear();
    return { status: r.getStatus(), exchanges: r.getExchanges() };
  });

  ipcMain.handle("trafficRecorder:remove", async (_event, id: string) => {
    r.remove(id);
    return { status: r.getStatus(), exchanges: r.getExchanges() };
  });
}

export type { RecordedExchange, TrafficRecorderStatus };
