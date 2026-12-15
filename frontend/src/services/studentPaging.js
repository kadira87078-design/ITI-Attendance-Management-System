// Pure pagination helper for list-style backend endpoints.
//
// The backend `listStudents` endpoint is paged (default page size 50), so
// callers that need the complete roster must keep fetching pages until the
// backend reports no more rows. This helper is transport-agnostic and
// unit-testable without Firebase (see frontend/tests/studentPaging.test.js).

export async function fetchAllPages(fetchPage, { pageSize = 500, maxPages = 100 } = {}) {
  const all = [];
  let page = 1;
  while (page <= maxPages) {
    const data = await fetchPage(page, pageSize);
    const rows = (data && data.students) || [];
    all.push(...rows);
    const hasMore =
      data && typeof data.hasMore === 'boolean' ? data.hasMore : rows.length === pageSize;
    if (!hasMore || rows.length === 0) break;
    page += 1;
  }
  return all;
}
