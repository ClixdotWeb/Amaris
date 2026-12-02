import { notFound } from "next/navigation";
import { getCategoryBySlug } from "@/lib/data/products";

/** Checked here, before the loading screen is sent, so a missing page answers with a real 404. */
export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ category: string }> }) {
  if (!(await getCategoryBySlug((await params).category))) notFound();
  return children;
}
