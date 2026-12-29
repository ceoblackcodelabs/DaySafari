from django.conf import settings
from django.core.cache import cache
from django.http import Http404, HttpResponse
from django.urls import reverse
from django.utils.translation import override
from django.views.decorators.http import require_GET

from .utils import clean_text, site_url

# Search engines and AI search / citation crawlers are welcome; private and system paths are not.
ALLOWED_BOTS = ['Googlebot', 'Bingbot', 'Applebot', 'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User',
                'PerplexityBot', 'Perplexity-User', 'Google-Extended']
DISALLOW = ['/*/admin/', '/admin/', '/*/accounts/', '/accounts/', '/api/', '/search/', '/*/search/', '/ckeditor5/', '/i18n/']


@require_GET
def robots_txt(request):
    block = '\n'.join(f'Disallow: {p}' for p in DISALLOW)
    parts = [f'User-agent: {bot}\nAllow: /\n{block}' for bot in ALLOWED_BOTS]
    parts.append(f'User-agent: *\nAllow: /\n{block}')
    body = '\n\n'.join(parts) + f'\n\nSitemap: {site_url()}/sitemap.xml\n'
    return HttpResponse(body, content_type='text/plain; charset=utf-8')


def _line(title, path, note=''):
    return f'- [{title}]({site_url()}{path})' + (f': {clean_text(note)[:140]}' if note else '')


def build_llms():
    from Home.models import Blogs, Guide
    from Hotels.models import Hotel
    from Places.models import AwesomePackages, Destinations
    with override('en'):
        name = getattr(settings, 'SEO_SITE_NAME', 'Day Safaris Adventures')
        out = [f'# {name}', '',
               f'> {getattr(settings, "SEO_DESCRIPTION", "")}', '',
               f'Phone/WhatsApp: {getattr(settings, "SEO_PHONE", "")}. Email: {getattr(settings, "SEO_EMAIL", "")}. '
               f'Prices are quoted in USD and KES; every quote is written for the traveller\'s dates and budget.', '']
        pages = [('Home', 'home'), ('About us', 'about'), ('Services', 'services'), ('Safari and travel packages', 'packages'),
                 ('Hotels', 'hotels'), ('Cruises', 'cruises'), ('Airport transfers', 'airport_transfers'),
                 ('Tailor-made holidays', 'holiday_tailor_made_tours'), ('African wildlife tours', 'african_wildlife_tours'),
                 ('Travel partnerships', 'travel_partnerships'), ('Frequently asked questions', 'faq'),
                 ('Contact and get a quote', 'contact'), ('Blog', 'blog'), ('Social links', 'socials')]
        out += ['## Key pages', ''] + [_line(t, reverse(n)) for t, n in pages] + ['']
        pk = list(AwesomePackages.objects.exclude(slug__isnull=True).exclude(slug='').order_by('-created_at')[:25])
        if pk:
            out += ['## Packages', ''] + [_line(p.name, reverse('package_detail', args=[p.slug]), f'{p.days} days from {p.price}') for p in pk] + ['']
        ds = list(Destinations.objects.all()[:25])
        if ds:
            out += ['## Destinations', ''] + [_line(d.name, reverse('destination_detail', args=[d.pk]), getattr(d, 'description', '')) for d in ds] + ['']
        hs = list(Hotel.objects.filter(is_published=True).exclude(slug='')[:20])
        if hs:
            out += ['## Hotels', ''] + [_line(h.name, reverse('hotel_detail', args=[h.slug])) for h in hs] + ['']
        bs = list(Blogs.objects.exclude(slug__isnull=True).exclude(slug='').order_by('-published_date')[:25])
        if bs:
            out += ['## Blog', ''] + [_line(b.title, reverse('blog_detail', args=[b.slug]), getattr(b, 'seo_description', '')) for b in bs] + ['']
        gs = list(Guide.objects.filter(is_active=True)[:20])
        if gs:
            out += ['## Our travel consultants', ''] + [_line(g.name, reverse('guide_detail', args=[g.slug]), getattr(g, 'role', '')) for g in gs] + ['']
        out += ['## Optional', '', f'- [Sitemap]({site_url()}/sitemap.xml)', '']
    return '\n'.join(out)


@require_GET
def llms_txt(request):
    body = cache.get('llms_txt')
    if body is None:
        body = build_llms()
        cache.set('llms_txt', body, 3600)
    return HttpResponse(body, content_type='text/plain; charset=utf-8')


@require_GET
def indexnow_key(request):
    key = getattr(settings, 'INDEXNOW_KEY', '')
    if not key:
        raise Http404
    return HttpResponse(key, content_type='text/plain; charset=utf-8')
