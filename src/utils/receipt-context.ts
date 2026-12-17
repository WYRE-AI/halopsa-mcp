import { AsyncLocalStorage } from "node:async_hooks";

export const CHANGE_RECEIPTS_HEADER = "x-conduit-change-receipts";

const receiptStore = new AsyncLocalStorage<boolean>();
let warnedInvalidMode = false;

function resolveReceiptSetting(
  mode: string | undefined,
  s2sVerified = false,
  header?: string
): boolean {
  switch (mode) {
    case "on":
      return true;
    case "header":
      return s2sVerified && header === "1";
    case undefined:
    case "off":
      return false;
    default:
      if (!warnedInvalidMode) {
        warnedInvalidMode = true;
        console.warn("Invalid CHANGE_RECEIPTS mode; defaulting to off.");
      }
      return false;
  }
}

export function runWithChangeReceipts<T>(
  mode: string | undefined,
  s2sVerified: boolean,
  header: string | undefined,
  fn: () => T
): T {
  return receiptStore.run(resolveReceiptSetting(mode, s2sVerified, header), fn);
}

export function changeReceiptsEnabled(): boolean {
  return receiptStore.getStore() ?? resolveReceiptSetting(process.env.CHANGE_RECEIPTS);
}
