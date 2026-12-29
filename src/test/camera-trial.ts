import type { WebContents } from "electron";
import type { WindowCallPage } from "../main/call-page";
import { sourceItems } from "../main/menu";

/** The local step before a paid trial. Only a menu click can start a preview. */
export async function cameraTrialMenu(page: Pick<WindowCallPage, "cameraList" | "previewCamera">, report: (problem: string) => void, selected?: (name: string) => void) {
  const cameras = await page.cameraList().catch(() => null);
  if (!cameras?.length) {
    report(cameras ? "本機預覽：沒有可選的鏡頭，請檢查連接和權限。" : "本機預覽：通話頁無法列出鏡頭。");
    return [];
  }
  return sourceItems(cameras, null, (source) => {
    selected?.(source.name);
    void page.previewCamera(source.id, () => report("本機預覽：鏡頭或通話頁已中斷。"))
      .catch((error) => report("本機預覽：" + error.message));
  });
}

/** Use the trial's 夥伴 window and a separate, unconnected 通話頁. Close it before the teacher starts the call. */
export async function prepareCameraTrial(view: Pick<WebContents, "send">, report: (problem: string) => void) {
  const { WindowCallPage } = await import("../main/call-page");
  const page = new WindowCallPage(true, (frame) => view.send("buddy:preview", frame));
  function close() {
    page.close();
    view.send("buddy:video", null);
  }
  function fail(problem: string) {
    close();
    report(problem);
  }
  const items = await cameraTrialMenu(page, fail, (name) => {
    view.send("buddy:video", { text: "本機預覽 · " + name, camera: true });
  });
  return { items, close };
}
