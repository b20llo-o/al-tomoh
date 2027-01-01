import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { BookForm } from "@/components/admin/book-form";
import { getAdminBook, getAllCategories } from "@/lib/admin-data";
import { booksListReturn } from "@/lib/admin-return";
import type { Book } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function EditBookPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string }>;
}) {
  const [{ id }, { back }] = await Promise.all([params, searchParams]);
  const returnTo = booksListReturn(back);
  const [book, categories] = await Promise.all([getAdminBook(id), getAllCategories()]);

  if (!book) notFound();

  return (
    <div>
      <Link
        prefetch={false}
        href={returnTo}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-brand-600 dark:hover:text-brand-400"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
        All books
      </Link>
      <PageHeader title="Edit book" description={(book as Book).title} />
      {/* key: remount when moving between books, otherwise React reuses the
          form and its uncontrolled inputs keep the previous book's text. */}
      <BookForm
        key={(book as Book).id}
        categories={categories}
        book={book as Book}
        returnTo={returnTo}
      />
    </div>
  );
}
