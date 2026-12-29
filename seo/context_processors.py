from django.conf import settings

from .utils import canonical_for, site_url

OG_LOCALES = {'en': 'en_US', 'fr': 'fr_FR', 'sw': 'sw_KE', 'es': 'es_ES', 'de': 'de_DE', 'it': 'it_IT'}


def seo(request):
    """Defaults every page can use without repeating them: canonical URL, site name, social image, og:locale."""
    from django.utils.translation import get_language
    lang = (get_language() or 'en')[:2]
    from datetime import date
    return {
        'today_iso': date.today().isoformat(),
        'canonical_url': canonical_for(request),
        'site_url': site_url(),
        'site_name': getattr(settings, 'SEO_SITE_NAME', 'Day Safaris Adventures'),
        'seo_default_image': f"{site_url()}{getattr(settings, 'SEO_DEFAULT_OG_IMAGE', '/static/images/og-default.jpg')}",
        'bing_verification': getattr(settings, 'BING_SITE_VERIFICATION', ''),
        'og_locale': OG_LOCALES.get(lang, 'en_US'),
        'og_locale_alternates': [v for k, v in OG_LOCALES.items() if k != lang],
    }
