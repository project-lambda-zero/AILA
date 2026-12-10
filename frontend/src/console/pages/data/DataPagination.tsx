import type { JSX } from "react";

import { Pagination as CarbonPagination } from "@carbon/react";

import "./CarbonTable.css";

export interface DataPaginationProps {
  label: string;
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  setPage: (page: number) => void;
}

/** Server/client collection pagination, separated from the filter toolbar. */
export function DataPagination({
  label,
  page,
  pageCount,
  pageSize,
  total,
  setPage,
}: DataPaginationProps): JSX.Element {
  return (
    <CarbonPagination
      className="dp-data-pagination"
      aria-label={label}
      backwardText="Previous"
      forwardText="Next"
      itemsPerPageText="Rows per page"
      itemRangeText={(min, max, count) => `${min}–${max} of ${count} ${count === 1 ? "record" : "records"}`}
      pageRangeText={(current) => `Page ${current} of ${pageCount}`}
      pageSelectLabelText={(count) => `Page of ${count} ${count === 1 ? "page" : "pages"}`}
      page={page}
      pageSize={pageSize}
      pageSizes={[pageSize]}
      totalItems={total}
      isLastPage={page >= pageCount}
      onChange={({ page: nextPage }) => setPage(Math.min(pageCount, Math.max(1, nextPage)))}
      size="md"
    />
  );
}
