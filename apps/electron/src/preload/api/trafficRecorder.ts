import { ipcRenderer } from "electron";
import type {
  RecordedExchange,
  TrafficRecorderStartOptions,
  TrafficRecorderStatus,
} from "../../shared/trafficRecorder";

export interface TrafficRecorderState {
  status: TrafficRecorderStatus;
  exchanges: RecordedExchange[];
}

export const trafficRecorderApi = {
  getState: (): Promise<TrafficRecorderState> => ipcRenderer.invoke("trafficRecorder:getState"),
  start: (options?: TrafficRecorderStartOptions): Promise<TrafficRecorderState> =>
    ipcRenderer.invoke("trafficRecorder:start", options ?? {}),
  stop: (): Promise<{ status: TrafficRecorderStatus }> => ipcRenderer.invoke("trafficRecorder:stop"),
  clear: (): Promise<TrafficRecorderState> => ipcRenderer.invoke("trafficRecorder:clear"),
  remove: (id: string): Promise<TrafficRecorderState> => ipcRenderer.invoke("trafficRecorder:remove", id),
  onExchange: (callback: (entry: RecordedExchange) => void) => {
    const handler = (_: unknown, entry: RecordedExchange) => callback(entry);
    ipcRenderer.on("trafficRecorder:exchange", handler);
    return () => ipcRenderer.removeListener("trafficRecorder:exchange", handler);
  },
  onStatus: (callback: (status: TrafficRecorderStatus) => void) => {
    const handler = (_: unknown, status: TrafficRecorderStatus) => callback(status);
    ipcRenderer.on("trafficRecorder:status", handler);
    return () => ipcRenderer.removeListener("trafficRecorder:status", handler);
  },
};
