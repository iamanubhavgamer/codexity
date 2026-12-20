import { NextResponse } from "next/server";
import { getProviderDirectory } from "@/lib/model-router";

export async function GET() {
  const info = getProviderDirectory();
  return NextResponse.json(info, {
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
