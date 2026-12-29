"""Crawl hygiene: one host, lowercase duplicates redirected, and noindex headers for private/system paths."""
from django.conf import settings
from django.http import HttpResponsePermanentRedirect
from django.urls import Resolver404, resolve

from .utils import site_url

NOINDEX_PREFIXES = ('/api/', '/ckeditor5/', '/i18n/')
NOINDEX_PARTS = ('/admin/', '/accounts/')
SKIP_PREFIXES = ('/static/', '/media/', '/favicon', '/robots.txt', '/sitemap.xml', '/llms.txt')


class CanonicalHostMiddleware:
    """www.example.com -> example.com (and the reverse, if SITE_URL uses www) with a 301, so one host gets indexed."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not settings.DEBUG:
            canonical = site_url().split('://', 1)[-1].lower()
            host = request.get_host().split(':')[0].lower()
            bare = canonical[4:] if canonical.startswith('www.') else canonical
            if host != canonical and host in (bare, 'www.' + bare):
                return HttpResponsePermanentRedirect(f'{site_url()}{request.get_full_path()}')
        return self.get_response(request)


class LowercaseRedirectMiddleware:
    """/EN/Blog/ -> /en/blog/ with a 301 when only the lowercase form is a real page. Routes that are legitimately
    mixed-case (e.g. /trekking/Mt-Kenya/) keep working as they are."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        if request.method in ('GET', 'HEAD') and path != path.lower() and not path.startswith(SKIP_PREFIXES):
            try:
                resolve(path)
            except Resolver404:
                try:
                    resolve(path.lower())
                except Resolver404:
                    pass
                else:
                    qs = request.META.get('QUERY_STRING')
                    return HttpResponsePermanentRedirect(path.lower() + (f'?{qs}' if qs else ''))
        return self.get_response(request)


class RobotsHeaderMiddleware:
    """X-Robots-Tag: noindex on admin, accounts, API and other system responses, whatever the template says."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        path = request.path
        if path.startswith(NOINDEX_PREFIXES) or any(p in path for p in NOINDEX_PARTS):
            response['X-Robots-Tag'] = 'noindex, nofollow'
        return response


class LegacyLanguageRedirectMiddleware:
    """The site is one English site at plain addresses (no /en/ prefix); the old /en/ /fr/ /sw/ /es/ /de/ /it/ variants 301 to the bare address. The site is one English site translated by Google Translate in the browser, so the old /fr/ /sw/ /es/ /de/ /it/
    address variants redirect to the English page (301) and search engines keep one version of every page."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        if request.method in ('GET', 'HEAD') and len(path) >= 3 and path[0] == '/' and path[3:4] in ('/', '') and path[1:3].lower() in ('en', 'fr', 'sw', 'es', 'de', 'it'):
            qs = request.META.get('QUERY_STRING')
            return HttpResponsePermanentRedirect((path[3:] or '/') + (f'?{qs}' if qs else ''))
        return self.get_response(request)


class SecurityHeadersMiddleware:
    """Extra browser protections that cannot break pages: no framing by other sites, no plugins, forms only to
    this site, a locked-down base URL, and unused powerful browser features switched off."""

    CSP = "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'"
    PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()'

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.method == 'POST' and request.path.rstrip('/').endswith(('/admin/login', '/accounts/login')):
            from django.http import HttpResponse
            from ClientRequests.antispam import get_client_ip, hit_rate_limit
            # password guessing: at most 8 sign-in attempts per 5 minutes and 30 per hour from one address
            wait = hit_rate_limit(get_client_ip(request), 'login', ((8, 300), (30, 3600)))
            if wait:
                return HttpResponse('Too many sign-in attempts. Please wait a few minutes and try again.', status=429,
                                    headers={'Retry-After': str(wait)})
        response = self.get_response(request)
        response.headers.setdefault('Content-Security-Policy', self.CSP)
        response.headers.setdefault('Permissions-Policy', self.PERMISSIONS)
        response.headers.setdefault('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
        return response
