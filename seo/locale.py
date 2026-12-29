from django.conf import settings
from django.middleware.locale import LocaleMiddleware
from django.utils import translation


class EnglishLocaleMiddleware(LocaleMiddleware):
    """Language comes from the address only (always English by default). Visitors read the site in their own language
    through Google Translate, so the browser's Accept-Language header must not send them to another version."""

    def process_request(self, request):
        language = translation.get_language_from_path(request.path_info) or settings.LANGUAGE_CODE
        translation.activate(language)
        request.LANGUAGE_CODE = translation.get_language()
