"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, RotateCw } from "lucide-react";
import type { TutorialChapter } from "@/lib/admin/tutorial";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const SPEEDS = [0.75, 1, 1.25, 1.5];

/** The admin tutorial: video + chapter list. Clicking a chapter jumps to it; the current chapter is highlighted. */
export function TutorialPlayer({ src, poster, chapters }: { src: string; poster: string; chapters: TutorialChapter[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);

  const current = chapters.reduce((at, c, i) => (time >= c.start - 0.2 ? i : at), 0);
  const next = chapters[current + 1];
  const end = (i: number) => chapters[i + 1]?.start ?? (duration || chapters[i].start);

  const seek = (t: number, play = false) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(t, (v.duration || t + 1) - 0.1));
    if (play) void v.play().catch(() => {});
  };
  const jump = (i: number) => seek(chapters[i].start + 0.05, true);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed]);

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-4">
        <div className="overflow-hidden rounded-card bg-maroon-dark shadow-[var(--shadow-card)]">
          {failed ? (
            <p className="p-10 text-center text-sm text-cream">The video couldn&apos;t load. Check your internet connection and refresh the page.</p>
          ) : (
            <video
              ref={video}
              src={src}
              poster={poster}
              controls
              preload="metadata"
              playsInline
              className="block aspect-video w-full max-w-full bg-black"
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              onError={() => setFailed(true)}
            />
          )}
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-cream">
            <button type="button" onClick={() => jump(Math.max(0, time - chapters[current].start > 3 ? current : current - 1))} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-white/10">
              <ChevronLeft className="size-4" aria-hidden /> Chapter
            </button>
            <button type="button" onClick={() => seek(time - 10)} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-white/10" aria-label="Back 10 seconds">
              <RotateCcw className="size-4" aria-hidden /> 10s
            </button>
            <button type="button" onClick={() => seek(time + 10)} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-white/10" aria-label="Forward 10 seconds">
              10s <RotateCw className="size-4" aria-hidden />
            </button>
            <button type="button" onClick={() => next && jump(current + 1)} disabled={!next} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40">
              Chapter <ChevronRight className="size-4" aria-hidden />
            </button>
            <div className="ml-auto flex rounded-md bg-white/10 p-0.5" role="group" aria-label="Playback speed">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={speed === s}
                  onClick={() => setSpeed(s)}
                  className={`rounded px-2 py-1 text-xs tabular-nums ${speed === s ? "bg-cream text-maroon-dark" : "text-cream/80 hover:text-cream"}`}
                >
                  {s}×
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="card flex flex-wrap items-center justify-between gap-4 rounded-card px-5 py-4">
          <div className="min-w-0">
            <p className="text-[11px] tracking-[0.2em] text-gold uppercase">Now playing</p>
            <p className="font-display text-2xl leading-tight">
              {chapters[current].n ? `${chapters[current].n}. ` : ""}
              {chapters[current].title}
            </p>
            <p className="text-[13px] text-muted">{chapters[current].summary}</p>
          </div>
          {next && (
            <button type="button" onClick={() => jump(current + 1)} className="btn-outline btn-sm">
              Up next: {next.n ? `${next.n}. ` : ""}
              {next.title}
            </button>
          )}
        </div>
      </div>

      <nav aria-label="Tutorial chapters" className="card overflow-hidden rounded-card">
        <div className="flex items-baseline justify-between px-5 pt-5 pb-3">
          <h2 className="font-display text-2xl">Chapters</h2>
          <span className="text-[13px] text-muted tabular-nums">{duration ? fmt(duration) : `${chapters.length} chapters`}</span>
        </div>
        <ol className="max-h-[70vh] overflow-y-auto px-2 pb-3">
          {chapters.map((c, i) => {
            const on = i === current;
            return (
              <li key={c.title}>
                <button
                  type="button"
                  onClick={() => jump(i)}
                  aria-current={on ? "step" : undefined}
                  className={`grid w-full grid-cols-[2rem_1fr_auto] items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${on ? "bg-maroon text-white" : "hover:bg-cream"}`}
                >
                  <span className={`grid size-7 place-items-center rounded-full text-[12px] font-medium tabular-nums ${on ? "bg-gold-light text-maroon-dark" : "bg-cream text-maroon"}`}>{c.n ?? (i === 0 ? "▶" : "✓")}</span>
                  <span className="min-w-0">
                    <span className="block text-sm leading-snug">{c.title}</span>
                    <span className={`block truncate text-[12px] ${on ? "text-white/75" : "text-muted"}`}>{c.summary}</span>
                  </span>
                  <span className={`text-[12px] tabular-nums ${on ? "text-white/80" : "text-muted"}`}>{fmt(c.start)}</span>
                </button>
                {on && duration > 0 && (
                  <div className="mx-3 mb-1 h-0.5 overflow-hidden rounded bg-sand" aria-hidden>
                    <div className="h-full bg-maroon" style={{ width: `${Math.min(100, ((time - c.start) / Math.max(1, end(i) - c.start)) * 100)}%` }} />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}
