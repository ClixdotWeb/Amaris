import { NextResponse } from "next/server";
import { pingStore } from "@/lib/db/store";

export const dynamic = "force-dynamic";

/** For Coolify's health check: 200 when the app and its data are reachable, else 503. Says nothing private. */
export async function GET() {
  try {
    await pingStore();
    return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[health]", e instanceof Error ? e.message : e);
    return NextResponse.json({ status: "error" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
