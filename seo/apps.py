from django.apps import AppConfig


class SeoConfig(AppConfig):
    name = 'seo'

    def ready(self):
        from . import signals  # noqa: F401  (IndexNow pings on publish/update)
