"use client";

import { useId } from "react";
import { ChevronDown } from "lucide-react";

export interface SeriesChannelOption {
  channel_id: string;
  name: string;
}

export function SeriesChannelField({
  label,
  channels,
  value,
  onChange,
  disabled,
}: {
  label: string;
  channels: SeriesChannelOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const selected = channels.find((channel) => channel.channel_id === value);

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="g2-label" htmlFor={id}>{label}</label>
      <div className="relative min-w-0">
        <select
          id={id}
          className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {channels.map((channel) => (
            <option key={channel.channel_id} value={channel.channel_id}>
              {channel.name} ({channel.channel_id})
            </option>
          ))}
        </select>
        {/* Keep the native picker and give long channel names room to wrap when it is closed. */}
        <span
          aria-hidden="true"
          className="ns-field pointer-events-none flex items-center gap-3 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--ns-focus)] peer-disabled:opacity-55"
        >
          <span className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
            {selected ? <><bdi>{selected.name}</bdi> (<bdi>{selected.channel_id}</bdi>)</> : "—"}
          </span>
          <ChevronDown size={16} className="shrink-0" />
        </span>
      </div>
    </div>
  );
}
