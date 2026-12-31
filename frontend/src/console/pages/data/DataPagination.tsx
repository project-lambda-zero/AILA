import { useId } from "react";
import type { JSX } from "react";

import { Label } from "@/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface DataPaginationProps {
  label: string;
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  setPage: (page: number) => void;
  setPageSize?: (size: number) => void;
}

/** Server/client collection pagination, separated from the filter toolbar. */
export function DataPagination({
  label,
  page,
  pageCount,
  pageSize,
  total,
  setPage,
  setPageSize,
}: DataPaginationProps): JSX.Element {
  const pageSizeId = useId();
  const pageSelectId = useId();
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const pageNumbers = Array.from(new Set([1, pageCount, page - 1, page, page + 1]))
    .filter((candidate) => candidate >= 1 && candidate <= pageCount)
    .sort((a, b) => a - b);
  const pageItems: Array<number | `ellipsis-${number}`> = [];
  for (const [index, pageNumber] of pageNumbers.entries()) {
    const previous = pageNumbers[index - 1];
    if (previous !== undefined && pageNumber - previous > 1) pageItems.push(`ellipsis-${previous}`);
    pageItems.push(pageNumber);
  }
  const goToPage = (nextPage: number): void => {
    setPage(Math.min(pageCount, Math.max(1, nextPage)));
  };
  const pageOptions = Array.from({ length: pageCount }, (_, index) => {
    const value = String(index + 1);
    return { value, label: `Page ${value}` };
  });

  return (
    <Pagination className="dp-data-pagination flex-wrap gap-3 border-t border-border py-3 tabular-nums" aria-label={label}>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span role="status" aria-live="polite">{first}–{last} of {total} {total === 1 ? "record" : "records"}</span>
        <Select
          items={pageOptions}
          value={String(page)}
          onValueChange={(value: string | null) => {
            if (value !== null) goToPage(Number(value));
          }}
        >
          <SelectTrigger
            id={pageSelectId}
            aria-label={`Page of ${pageCount} ${pageCount === 1 ? "page" : "pages"}`}
            size="sm"
            className="min-w-32"
          >
            <SelectValue>{(value: string | null) => `Page ${value ?? page} of ${pageCount}`}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {pageOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Label htmlFor={pageSizeId}>Rows per page</Label>
        <Select
          items={(setPageSize ? [25, 50, 100] : [pageSize]).map((size) => ({ value: String(size), label: String(size) }))}
          value={String(pageSize)}
          disabled={!setPageSize}
          onValueChange={(value) => {
            if (value !== null) setPageSize?.(Number(value));
          }}
        >
          <SelectTrigger id={pageSizeId} aria-label="Rows per page" size="sm" className="w-20">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(setPageSize ? [25, 50, 100] : [pageSize]).map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <PaginationContent className="flex-wrap">
        <PaginationItem>
          <PaginationPrevious
            href="#"
            role="link"
            aria-label="Previous"
            text="Previous"
            aria-disabled={page <= 1}
            tabIndex={page <= 1 ? -1 : undefined}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={(event) => {
              event.preventDefault();
              if (page > 1) goToPage(page - 1);
            }}
          />
        </PaginationItem>
        {pageItems.map((item) => (
          <PaginationItem key={item}>
            {typeof item === "number" ? (
              <PaginationLink
                href="#"
                role="link"
                aria-label={`Page ${item}`}
                isActive={item === page}
                onClick={(event) => {
                  event.preventDefault();
                  if (item !== page) goToPage(item);
                }}
              >
                {item}
              </PaginationLink>
            ) : <PaginationEllipsis />}
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext
            href="#"
            role="link"
            aria-label="Next"
            text="Next"
            aria-disabled={page >= pageCount}
            tabIndex={page >= pageCount ? -1 : undefined}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={(event) => {
              event.preventDefault();
              if (page < pageCount) goToPage(page + 1);
            }}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
