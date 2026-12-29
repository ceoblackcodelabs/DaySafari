"""IndexNow: tell Bing/Yandex and other IndexNow engines when a page is published or changed.
Does nothing unless INDEXNOW_KEY is set, DEBUG is off and the model has a public URL. Never blocks or breaks a save."""
import json
import logging
import threading
import urllib.request

from django.conf import settings
from django.db.models.signals import post_save
from django.urls import NoReverseMatch, reverse
from django.utils.translation import override

from .utils import site_url

log = logging.getLogger('seo.indexnow')
ENDPOINT = 'https://api.indexnow.org/indexnow'


def _urls(instance):
    """The page in every language, as absolute URLs (empty when the object has no public page)."""
    from Home.models import Blogs, Guide
    from Hotels.models import Hotel
    from Places.models import AwesomePackages
    spec = {Blogs: ('blog_detail', 'slug', lambda o: o.slug), AwesomePackages: ('package_detail', 'slug', lambda o: o.slug),
            Hotel: ('hotel_detail', 'slug', lambda o: o.slug if o.is_published else None),
            Guide: ('guide_detail', 'slug', lambda o: o.slug if o.is_active else None)}
    entry = spec.get(type(instance))
    if not entry:
        return []
    name, _a, getter = entry
    value = getter(instance)
    if not value:
        return []
    out = []
    for code, _label in settings.LANGUAGES:
        try:
            with override(code):
                out.append(site_url() + reverse(name, args=[value]))
        except NoReverseMatch:
            pass
    return out


def ping(urls):
    key = getattr(settings, 'INDEXNOW_KEY', '')
    if not key or not urls:
        return
    host = site_url().split('://', 1)[-1]
    body = json.dumps({'host': host, 'key': key, 'keyLocation': f'{site_url()}/{key}.txt', 'urlList': urls}).encode()
    try:
        req = urllib.request.Request(ENDPOINT, data=body, headers={'Content-Type': 'application/json; charset=utf-8'})
        urllib.request.urlopen(req, timeout=5).read()
    except Exception as exc:               # a failed ping must never matter to the site
        log.warning('IndexNow ping failed: %s', exc)


def _on_save(sender, instance, **kwargs):
    if settings.DEBUG or not getattr(settings, 'INDEXNOW_KEY', '') or kwargs.get('raw'):
        return
    urls = _urls(instance)
    if urls:
        threading.Thread(target=ping, args=(urls,), daemon=True).start()


def _connect():
    from Home.models import Blogs, Guide
    from Hotels.models import Hotel
    from Places.models import AwesomePackages
    for model in (Blogs, AwesomePackages, Hotel, Guide):
        post_save.connect(_on_save, sender=model, dispatch_uid=f'indexnow-{model.__name__}')


_connect()
