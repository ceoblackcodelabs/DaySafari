"""Shared SEO helpers: the one canonical origin, tracking-parameter stripping, page lists for robots/llms."""
import re
from urllib.parse import parse_qsl, urlencode

from django.conf import settings

TRACKING = re.compile(r'^(utm_.*|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|_ga|ref|source)$', re.I)


def site_url():
    return getattr(settings, 'SITE_URL', 'https://daysafarisadventures.co.ke').rstrip('/')


def canonical_for(request):
    """Absolute canonical URL: production origin + path + the query parameters that change content (page, filters),
    without tracking parameters."""
    params = [(k, v) for k, v in parse_qsl(request.META.get('QUERY_STRING', ''), keep_blank_values=False) if not TRACKING.match(k)]
    params.sort()
    return f"{site_url()}{request.path}" + (f'?{urlencode(params)}' if params else '')


def clean_text(text):
    text = re.sub(r'</?(p|br|li|ul|ol|div|h[1-6]|tr|td|th)\b[^>]*>', ' ', str(text or ''), flags=re.I)   # block tags separate words
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '', text)).strip()                                   # inline tags do not
