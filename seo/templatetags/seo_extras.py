"""Template helpers: length-capped title/description, JSON-LD blocks (organisation, website, breadcrumbs, articles, FAQ)."""
import json
import re
from html import unescape

from django import template
from django.conf import settings
from django.urls import reverse
from django.utils.safestring import mark_safe
from django.utils.translation import gettext as _

from seo.utils import clean_text, site_url

register = template.Library()


# ---- length-capped meta text ---------------------------------------------------------------------------------
@register.filter
def seo_title(value, limit=60):
    """Keeps a title within ~60 characters: drops trailing ' | brand' / ' - brand' parts first, then cuts at a word."""
    t = clean_text(value)
    limit = int(limit)
    while len(t) > limit and re.search(r'\s[|\u2014\u2013-]\s', t):
        t = re.split(r'\s[|\u2014\u2013-]\s(?!.*\s[|\u2014\u2013-]\s)', t)[0].rstrip()
    if len(t) > limit:
        t = t[:limit - 1].rsplit(' ', 1)[0].rstrip(' ,;:|-') + '\u2026'
    return t


@register.filter
def seo_description(value, limit=155):
    t = clean_text(value)
    limit = int(limit)
    if len(t) > limit:
        t = t[:limit - 1].rsplit(' ', 1)[0].rstrip(' ,;:|-') + '\u2026'
    return t


# ---- capture a block's rendered text so it can be shortened or reused -----------------------------------------
class CaptureNode(template.Node):
    def __init__(self, nodelist, var):
        self.nodelist, self.var = nodelist, var

    def render(self, context):
        context[self.var] = mark_safe(self.nodelist.render(context).strip())
        return ''


@register.tag
def capture(parser, token):
    """{% capture as name %}...{% endcapture %}: render the inner content into a variable instead of printing it."""
    bits = token.split_contents()
    if len(bits) != 3 or bits[1] != 'as':
        raise template.TemplateSyntaxError('Use {% capture as name %}')
    nodelist = parser.parse(('endcapture',))
    parser.delete_first_token()
    return CaptureNode(nodelist, bits[2])


def _ld(data):
    """Safe inline JSON-LD (a closing script tag inside a string cannot break out)."""
    body = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    return mark_safe(f'<script type="application/ld+json">{body}</script>')


# ---- site-wide ------------------------------------------------------------------------------------------------
def organization():
    base = site_url()
    org = {
        '@type': 'TravelAgency', '@id': f'{base}/#org',
        'name': getattr(settings, 'SEO_SITE_NAME', 'Day Safaris Adventures'), 'url': f'{base}/',
        'logo': f"{base}{getattr(settings, 'SEO_LOGO', '/static/img/android-chrome-512x512.png')}",
        'image': f"{base}{getattr(settings, 'SEO_DEFAULT_OG_IMAGE', '/static/images/og-default.jpg')}",
        'description': getattr(settings, 'SEO_DESCRIPTION', ''),
        'slogan': getattr(settings, 'SEO_SLOGAN', ''),
        'email': getattr(settings, 'SEO_EMAIL', ''), 'telephone': getattr(settings, 'SEO_PHONE', ''),
        'address': {'@type': 'PostalAddress', 'addressLocality': getattr(settings, 'SEO_CITY', 'Nairobi'),
                    'addressCountry': getattr(settings, 'SEO_COUNTRY', 'KE')},
        'areaServed': getattr(settings, 'SEO_AREA_SERVED', []),
        'currenciesAccepted': getattr(settings, 'SEO_CURRENCIES', 'KES, USD'),
        'sameAs': list(getattr(settings, 'SOCIAL_PROFILES', [])),
        'contactPoint': {'@type': 'ContactPoint', 'telephone': getattr(settings, 'SEO_PHONE', ''), 'contactType': 'customer service',
                         'availableLanguage': ['English', 'Swahili', 'French', 'Spanish', 'German', 'Italian']},
    }
    return {k: v for k, v in org.items() if v not in ('', [], None)}


@register.simple_tag(takes_context=True)
def org_jsonld(context):
    """Organisation on every page; the WebSite entity only on the home page (what Google expects)."""
    graph = [organization()]
    request = context.get('request')
    match = getattr(request, 'resolver_match', None)
    if match and match.url_name == 'home':
        base = site_url()
        graph.append({'@type': 'WebSite', '@id': f'{base}/#site', 'url': f'{base}/', 'name': getattr(settings, 'SEO_SITE_NAME', ''),
                      'publisher': {'@id': f'{base}/#org'}, 'inLanguage': [c for c, _n in settings.LANGUAGES]})
    return _ld({'@context': 'https://schema.org', '@graph': graph})


# ---- per page ------------------------------------------------------------------------------------------------
SECTION_NAMES = {'blog': 'Blog', 'packages': 'Packages', 'hotels': 'Hotels', 'gallary': 'Gallery', 'services': 'Services', 'about': 'About us',
                 'faq': 'FAQ', 'contact': 'Contact', 'cruises': 'Cruises', 'airline': 'Airline tickets', 'brochures': 'Brochures',
                 'guide_detail': 'Our team', 'socials': 'Socials', 'airport_transfers': 'Airport transfers'}
DETAIL = {'blog_detail': ('blog', 'title', 'blog'), 'package_detail': ('package', 'name', 'packages'),
          'hotel_detail': ('hotel', 'name', 'hotels'), 'guide_detail': ('guide', 'name', None),
          'destination_detail': ('destination', 'name', None)}


@register.simple_tag(takes_context=True)
def breadcrumb_jsonld(context):
    """BreadcrumbList for inner pages: Home > section > this page. Nothing on the home page."""
    request = context.get('request')
    match = getattr(request, 'resolver_match', None)
    if not match or match.url_name in ('home', None):
        return ''
    base = site_url()
    items = [(_('Home'), reverse('home'))]
    name = match.url_name
    if name in DETAIL:
        var, attr, section = DETAIL[name]
        if section:
            items.append((_(SECTION_NAMES.get(section, section.title())), reverse(section)))
        obj = context.get(var)
        items.append((clean_text(getattr(obj, attr, '') or SECTION_NAMES.get(name, '')) or _('Details'), request.path))
    else:
        label = SECTION_NAMES.get(name) or name.replace('_', ' ').title()
        items.append((_(label), request.path))
    return _ld({'@context': 'https://schema.org', '@type': 'BreadcrumbList', 'itemListElement': [
        {'@type': 'ListItem', 'position': i, 'name': n, 'item': f'{base}{p}'} for i, (n, p) in enumerate(items, 1)]})


@register.simple_tag(takes_context=True)
def article_jsonld(context, blog):
    """BlogPosting with author, dates and image (the post's own schema_markup, if an editor wrote one, wins)."""
    if getattr(blog, 'schema_markup', ''):
        try:  # re-serialise so stray markup (a closing script tag) in the stored text can never break out of the script
            return _ld(json.loads(blog.schema_markup))
        except (ValueError, TypeError):
            pass  # not valid JSON: fall back to the generated schema below
    request, base = context.get('request'), site_url()
    image = ''
    try:
        image = f'{base}{blog.image.url}' if blog.image else ''
    except Exception:
        pass
    modified = getattr(blog, 'updated_at', None) or blog.published_date
    data = {'@context': 'https://schema.org', '@type': 'BlogPosting', 'headline': clean_text(blog.seo_title or blog.title)[:110],
            'description': clean_text(getattr(blog, 'seo_description', '') or blog.content)[:200],
            'author': {'@type': 'Organization' if 'Day Safaris' in (blog.author or '') else 'Person', 'name': blog.author or 'Day Safaris Adventures'},
            'publisher': {'@id': f'{base}/#org'}, 'datePublished': blog.published_date.isoformat(), 'dateModified': modified.isoformat(),
            'mainEntityOfPage': f'{base}{request.path}' if request else base}
    if image:
        data['image'] = [image]
    return _ld(data)


@register.simple_tag(takes_context=True)
def service_jsonld(context, name, description='', url=''):
    request, base = context.get('request'), site_url()
    return _ld({'@context': 'https://schema.org', '@type': 'Service', 'name': clean_text(name), 'description': clean_text(description)[:300],
                'provider': {'@id': f'{base}/#org'}, 'areaServed': getattr(settings, 'SEO_AREA_SERVED', []),
                'url': url or (f'{base}{request.path}' if request else base)})


@register.filter
def faq_jsonld(html):
    """Builds FAQPage JSON-LD from <details><summary>Question</summary><p>Answer</p></details> blocks in rendered HTML."""
    pairs = []
    for m in re.finditer(r'<details[^>]*>\s*<summary[^>]*>(.*?)</summary>(.*?)</details>', str(html), re.S):
        q = clean_text(unescape(re.sub(r'<span[^>]*>.*?</span>', '', m.group(1), flags=re.S)))
        a = clean_text(unescape(m.group(2)))
        if q and a:
            pairs.append({'@type': 'Question', 'name': q, 'acceptedAnswer': {'@type': 'Answer', 'text': a}})
    if not pairs:
        return ''
    return _ld({'@context': 'https://schema.org', '@type': 'FAQPage', 'mainEntity': pairs})
