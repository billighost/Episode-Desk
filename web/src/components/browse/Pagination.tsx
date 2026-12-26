import React from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";

interface PaginationProps {
  page: number;
  lastPage: number;
  disabled?: boolean;
  onPageChange: (nextPage: number) => void;
}

function buildPageList(current: number, last: number): Array<number | "ellipsis"> {
  if (last <= 7) {
    return Array.from({ length: last }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(last - 1, current + 1);

  if (left > 2) pages.push("ellipsis");
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < last - 1) pages.push("ellipsis");
  pages.push(last);
  return pages;
}

export const Pagination: React.FC<PaginationProps> = ({
  page,
  lastPage,
  disabled = false,
  onPageChange,
}) => {
  if (lastPage <= 1) return null;
  const entries = buildPageList(page, lastPage);

  return (
    <nav className="firn-pagination" aria-label="Release pages">
      <button
        type="button"
        className="page-chit"
        data-elastic="1"
        disabled={disabled || page <= 1}
        onClick={() => onPageChange(page - 1)}
        aria-label="Previous page"
      >
        <ArrowLeft size={14} />
        Prev
      </button>

      {entries.map((entry, idx) =>
        entry === "ellipsis" ? (
          <span
            key={`dots-${idx}`}
            style={{ padding: "0 6px", color: "var(--ink-3)", fontFamily: "var(--font-mono)" }}
          >
            …
          </span>
        ) : (
          <button
            key={entry}
            type="button"
            className={`page-chit ${entry === page ? "current" : ""}`}
            data-elastic="1"
            disabled={disabled}
            aria-current={entry === page ? "page" : undefined}
            onClick={() => onPageChange(entry)}
          >
            {entry}
          </button>
        ),
      )}

      <button
        type="button"
        className="page-chit"
        data-elastic="1"
        disabled={disabled || page >= lastPage}
        onClick={() => onPageChange(page + 1)}
        aria-label="Next page"
      >
        Next
        <ArrowRight size={14} />
      </button>
    </nav>
  );
};
