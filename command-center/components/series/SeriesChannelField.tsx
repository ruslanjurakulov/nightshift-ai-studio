"use client";

import { useId } from "react";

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
  const summaryId = selected ? `${id}-channel` : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="g2-label" htmlFor={id}>{label}</label>
      <select
        id={id}
        className="ns-field w-full min-w-0"
        value={value}
        disabled={disabled}
        aria-describedby={summaryId}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {channels.map((channel) => (
          <option key={channel.channel_id} value={channel.channel_id}>
            {channel.name} ({channel.channel_id})
          </option>
        ))}
      </select>
      {selected && (
        <p id={summaryId} className="m-0 text-sm text-[var(--color-muted)] [overflow-wrap:anywhere]">
          <bdi>{selected.name}</bdi> (<bdi>{selected.channel_id}</bdi>)
        </p>
      )}
    </div>
  );
}
