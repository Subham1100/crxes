"use client";

import { useRef, useState } from "react";

import { LABEL, formatBytes } from "@/components/ingest/controls";
import { MAX_FILES, MAX_FILE_BYTES } from "@/lib/ingest";

export function FileDrop({
  count,
  disabled,
  onFiles,
}: {
  /** Files already added, for the remaining-slots hint. */
  count: number;
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const full = count >= MAX_FILES;

  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled && !full) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled && !full) onFiles(Array.from(e.dataTransfer.files));
      }}
      className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-6 py-8 text-center transition ${
        over ? "border-[#3b82f6] bg-elevated" : "border-border bg-deep hover:border-muted"
      } ${disabled || full ? "cursor-not-allowed opacity-60" : ""}`}
    >
      <input
        ref={input}
        type="file"
        multiple
        disabled={disabled || full}
        className="sr-only"
        onChange={(e) => {
          if (e.target.files) onFiles(Array.from(e.target.files));
          // Clear it, so picking the same file again after removing it still fires.
          if (input.current) input.current.value = "";
        }}
      />
      <span className="text-primary">
        {full ? "File limit reached" : "Drop log files here, or click to choose"}
      </span>
      <span className={`mt-1.5 ${LABEL}`}>
        One file per service · up to {MAX_FILES} files, {formatBytes(MAX_FILE_BYTES)} each
      </span>
    </label>
  );
}
