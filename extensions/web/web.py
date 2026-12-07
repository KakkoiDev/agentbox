"""agentbox web tools, the Python side (run with -I from the web venv: ddgs + lxml).

    web.py search QUERY [N]   -> JSON [{title, url, snippet}]  (ddgs: several engines, no key)
    web.py fetch URL          -> the page as text (scripts and styles dropped), at most 400k characters
    web.py github QUERY [N]   -> JSON [{repo, stars, license, pushed, ...}]  (GitHub's public repository search)
    web.py package pypi|npm NAME -> JSON {version, license, ...}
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


def github(query, n=6):
    """Repositories matching a need, most starred first, with licence and last push (GitHub's public search API)."""
    url = 'https://api.github.com/search/repositories?' + urllib.parse.urlencode({'q': query, 'sort': 'stars', 'order': 'desc', 'per_page': n})
    req = urllib.request.Request(url, headers={'User-Agent': 'agentbox-prior-art', 'Accept': 'application/vnd.github+json'})
    with urllib.request.urlopen(req, timeout=20) as r:
        items = json.load(r).get('items', [])
    return [dict(repo=i['full_name'], url=i['html_url'], stars=i['stargazers_count'], license=(i.get('license') or {}).get('spdx_id'),
                 pushed=(i.get('pushed_at') or '')[:10], language=i.get('language'), archived=i.get('archived'),
                 description=(i.get('description') or '')[:200]) for i in items]


def package(ecosystem, name):
    """One package's licence, latest version and date (PyPI or npm): the facts needed before pulling it in."""
    if ecosystem == 'pypi':
        with urllib.request.urlopen(f'https://pypi.org/pypi/{urllib.parse.quote(name)}/json', timeout=20) as r:
            d = json.load(r)
        info = d['info']
        files = d.get('urls') or []
        return dict(name=name, version=info.get('version'), license=info.get('license_expression') or (info.get('license') or '')[:60] or
                    next((c.split(' :: ')[-1] for c in info.get('classifiers', []) if c.startswith('License')), None),
                    released=(files[0].get('upload_time') or '')[:10] if files else None, summary=info.get('summary'), home=info.get('home_page') or info.get('project_url'))
    with urllib.request.urlopen(f'https://registry.npmjs.org/{urllib.parse.quote(name, safe="@")}/latest', timeout=20) as r:
        d = json.load(r)
    return dict(name=name, version=d.get('version'), license=d.get('license'), summary=d.get('description'), home=d.get('homepage'))


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'search':
            print(json.dumps(search(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 8), ensure_ascii=False))
        elif sys.argv[1] == 'github':
            print(json.dumps(github(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 6), ensure_ascii=False))
        elif sys.argv[1] == 'package':
            print(json.dumps(package(sys.argv[2], sys.argv[3]), ensure_ascii=False))
        else:
            print(fetch(sys.argv[2]))
    except Exception as e:   # the model gets the reason, not a traceback
        print(f'web {sys.argv[1]} failed: {type(e).__name__}: {str(e)[:300]}')
