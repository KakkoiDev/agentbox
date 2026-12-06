"""agentbox web tools, the Python side (run with -I from the web venv: ddgs + lxml).

    web.py search QUERY [N]   -> JSON [{title, url, snippet}]  (ddgs: several engines, no key)
    web.py fetch URL          -> the page as text (scripts and styles dropped), at most 400k characters
Only http(s) to public addresses: a URL naming a private, loopback or link-local address is refused.
"""
import ipaddress, json, socket, sys, urllib.parse, urllib.request


def public(url):
    u = urllib.parse.urlparse(url)
    if u.scheme not in ('http', 'https') or not u.hostname:
        return False
    try:
        addrs = {a[4][0] for a in socket.getaddrinfo(u.hostname, u.port or (443 if u.scheme == 'https' else 80))}
    except OSError:
        return False
    return all(ipaddress.ip_address(a.split('%')[0]).is_global for a in addrs)


class NoPrivateRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not public(newurl):
            raise urllib.error.URLError(f'redirect to a non-public address refused: {newurl}')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def search(query, n=8):
    from ddgs import DDGS
    rows = DDGS(timeout=15).text(query, max_results=n, backend='auto')
    return [dict(title=r.get('title'), url=r.get('href'), snippet=r.get('body')) for r in rows]


def fetch(url):
    if not public(url):
        return f'refused: {url} is not a public http(s) address'
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (agentbox web_fetch)', 'Accept': 'text/html,text/plain,*/*'})
    with urllib.request.build_opener(NoPrivateRedirect).open(req, timeout=20) as r:
        kind = r.headers.get_content_type()
        raw = r.read(4 << 20)
    text = raw.decode('utf-8', 'replace')
    if 'html' in kind:
        import lxml.html
        doc = lxml.html.fromstring(text)
        for bad in doc.xpath('//script|//style|//noscript|//svg|//nav|//footer'):
            bad.drop_tree()
        text = '\n'.join(line.strip() for line in doc.text_content().splitlines() if line.strip())
    return text[:400_000]


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'search':
            print(json.dumps(search(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 8), ensure_ascii=False))
        else:
            print(fetch(sys.argv[2]))
    except Exception as e:   # the model gets the reason, not a traceback
        print(f'web {sys.argv[1]} failed: {type(e).__name__}: {str(e)[:300]}')
