import { ReadPilot } from 'readpilot';
// Inside a Next.js server route, supply an authenticated per-request loader.
export function createGET(authorize, loadItems) {
  return async function GET(request) {
    const { userId, tenantId } = await authorize(request);
    if (!userId) return new Response(null, { status: 401 });
    const pilot = new ReadPilot({
      session: { userId, tenantId, strict: true },
      queries: { items: { read: () => loadItems({ userId, tenantId }) } },
    });
    try {
      const result = await pilot.get('items');
      return Response.json(result.items, { headers: { 'Cache-Control': 'private, no-store' } });
    } finally {
      pilot.close();
    }
  };
}
