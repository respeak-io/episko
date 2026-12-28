// move.html's script: the page a release build opens on, ahead of the app, because state.ts reads
// the store as it loads. Tested logic is ./origin; the navigation is origin.rs's.
import { invoke } from "@tauri-apps/api/core";
import { MOVED, isOldAddress, packStore, unpackStore } from "./origin";

const openApp = () => location.replace("/");
const log = (level: string, msg: string) => invoke("log_frontend", { level, msg }).catch(() => {});

async function leave() {
  try {
    await invoke("origin_leave", { data: packStore(localStorage) });
  } catch (e) {
    await log("error", `store not moved, staying at the old address: ${e}`);
    openApp();
  }
}

async function arrive() {
  if (localStorage.getItem(MOVED)) return openApp();
  try {
    const raw = await invoke<string | null>("origin_arrive");
    if (raw === null) return; // on the way to the old address, to fetch it
    const n = unpackStore(localStorage, raw, new Date().toISOString());
    await log("info", `store moved to ${location.origin}: ${n} keys`);
    openApp();
  } catch (e) {
    await log("error", `store not moved, opening the old address: ${e}`);
    await invoke("origin_stay");
  }
}

void (isOldAddress(location) ? leave() : arrive());
