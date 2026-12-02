import { notFound } from "next/navigation";
import { getCollection } from "@/lib/data/content";

/** Checked here, before the loading screen is sent, so a missing page answers with a real 404. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  if (!(await getCollection((await params).slug))) notFound();
  return children;
}
