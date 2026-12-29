from django import template
from django.conf import settings
from django.utils.html import format_html, format_html_join

register = template.Library()
SITE = 'https://daysafarisadventures.co.ke'


@register.simple_tag
def hreflang_links(request):
    """One English version of every page (visitors translate it in the browser), so no language alternates are listed."""
    return ''
