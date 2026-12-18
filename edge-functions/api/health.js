// 健康检查接口  GET /api/health
export default function onRequest(context) {
  const body = {
    ok: true,
    service: 'squirrel-edu',
    version: '1.0',
    region: context.request.headers.get('eo-client-ip-region') || 'unknown',
    time: new Date().toISOString(),
  };
  return new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    },
  });
}
