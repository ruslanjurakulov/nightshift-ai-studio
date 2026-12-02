import { ChevronLeft, ChevronRight } from "lucide-react";

export function OwnerTablePagination({
  page, lastPage, previous, next, onPageChange,
}: {
  page: number;
  lastPage: number;
  previous: string;
  next: string;
  onPageChange: (page: number) => void;
}) {
  if (lastPage === 0) return null;

  // Keep focus on the button that reached the first or last page.
  return (
    <div className="oc-payment-page">
      <button type="button" className="oc-tool" aria-label={previous} aria-disabled={page === 0}
        onClick={() => { if (page > 0) onPageChange(page - 1); }}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <button type="button" className="oc-tool" aria-label={next} aria-disabled={page === lastPage}
        onClick={() => { if (page < lastPage) onPageChange(page + 1); }}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  );
}
