"use client";

import { useEffect, useState } from "react";
import { ATTEMPT_PREFIX, attemptStorageBlocked, attemptStore } from "@/lib/create-attempt-store";
import { sha256Hex } from "@/lib/sha256-hex";

interface Receipt {
  key: string;
  ceiling: number;
  modelHash: string;
  paramsHash: string;
}

/** Sign-out clears this alongside the channel runner's receipts. No account ID or input is written to storage. */
export function creativeReceiptName(scope: string): string {
  return `${ATTEMPT_PREFIX}creative:${sha256Hex(scope)}`;
}

export function creativeReceiptModel(name: string, model: string, routed = false): string {
  return sha256Hex(`${name}\0${routed ? "auto" : "exact"}\0${model}`);
}

export function creativeReceiptParams(name: string, params: Record<string, unknown>): string {
  return sha256Hex(`${name}\0${JSON.stringify(params)}`);
}

function readReceipt(name: string): Receipt | null {
  if (attemptStorageBlocked()) return null;
  try {
    const raw = attemptStore()?.getItem(name);
    if (!raw) return null;
    const receipt: Partial<Receipt> | null = JSON.parse(raw);
    if (!receipt || typeof receipt.key !== "string" || !/^studio:[a-z0-9-]{8,64}$/.test(receipt.key)) return null;
    if (typeof receipt.ceiling !== "number" || !Number.isFinite(receipt.ceiling) || receipt.ceiling < 0) return null;
    if (typeof receipt.modelHash !== "string" || !/^[0-9a-f]{64}$/.test(receipt.modelHash)) return null;
    if (typeof receipt.paramsHash !== "string" || !/^[0-9a-f]{64}$/.test(receipt.paramsHash)) return null;
    return { key: receipt.key, ceiling: receipt.ceiling, modelHash: receipt.modelHash, paramsHash: receipt.paramsHash };
  } catch {
    return null;
  }
}

/** Written before fetch so closing the panel or reloading mid-request can still replay the same paid order. */
export function rememberCreativeStart(name: string | null, key: string, ceiling: number, model: string, params: Record<string, unknown>, routed = false): void {
  if (!name || attemptStorageBlocked()) return;
  try {
    const receipt: Receipt = { key, ceiling, modelHash: creativeReceiptModel(name, model, routed), paramsHash: creativeReceiptParams(name, params) };
    attemptStore()?.setItem(name, JSON.stringify(receipt));
  } catch {
    // The form keeps its unanswered request in memory when storage is unavailable.
  }
}

export function useCreativeStartReceipt(name: string | null) {
  const [restored, setRestored] = useState<{ name: string; receipt: Receipt | null } | null>(null);
  useEffect(() => {
    setRestored(name ? { name, receipt: readReceipt(name) } : null);
  }, [name]);

  return {
    receipt: restored?.name === name ? restored.receipt : null,
    forget(receiptName: string | null, key: string) {
      if (!receiptName) return;
      setRestored((prev) => prev?.name === receiptName && prev.receipt?.key === key ? { name: receiptName, receipt: null } : prev);
      try {
        if (readReceipt(receiptName)?.key === key) attemptStore()?.removeItem(receiptName);
      } catch {
        // A denied storage operation cannot invalidate a server acknowledgement.
      }
    },
  };
}
