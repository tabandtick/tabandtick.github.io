from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
PAGE = '''<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Try</title>
<body style="padding:90px 20px;font:20px sans-serif"><button id="b" style="font-size:24px;padding:12px">Sign in</button><div id="log"></div><script>
function log(t) { var p = document.createElement('p'); p.textContent = t; document.getElementById('log').appendChild(p); }
var app = window.tabandtickApp;
app.tell = function(m) { if (m.type === 'open') log('open ' + m.list + ' ' + m.add); if (m.type === 'share') log('share ' + m.url + ' ' + m.text); };
app.answer = function(id, value) { log('answer ' + id + ' ' + value); };
document.getElementById('b').onclick = function() { app.post({ type: 'signIn', id: '1', url: 'http://localhost:8080/login' }); };
app.post({ type: 'ready' }); log('page ready');
</script>'''
LOGIN = '<!doctype html><title>Login</title><p>Going back</p><script>setTimeout(function() { location.replace("tabandtick://signed-in?code=ok&state=app-1"); }, 1500);</script>'
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (LOGIN if self.path.startswith('/login') else PAGE).encode()
        self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
ThreadingHTTPServer(('0.0.0.0', 8080), H).serve_forever()
