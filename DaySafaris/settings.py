"""
Django settings for DaySafaris project.
"""

from pathlib import Path
from django.utils.translation import gettext_lazy as _
from decouple import config
import mimetypes
import os

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent

# ========== SECURITY SETTINGS ==========
# Set SECRET_KEY in the server's .env; the fallback keeps existing setups working.
SECRET_KEY = config('SECRET_KEY', default='django-insecure-i9#fnbul=t8lgg$(zv1x^uq0y!+so2rq*&7*p4rph$iai!q&xl')

# SECURITY WARNING: never run with DEBUG=True in production; it also makes
# Django keep every SQL query in memory and render slow debug pages.
# Local development: put DEBUG=True in your .env.
DEBUG = config('DEBUG', default=False, cast=bool)
if not DEBUG and SECRET_KEY.startswith('django-insecure'):
    # the default key is public (it is in the source code): never run a live site on it
    from django.core.exceptions import ImproperlyConfigured
    raise ImproperlyConfigured('Set SECRET_KEY in the .env file.')

ALLOWED_HOSTS = ["*"] if DEBUG else [
    "daysafarisadventures.co.ke",
    "www.daysafarisadventures.co.ke",
    "localhost",
    "127.0.0.1",
    "10.5.12.133",
    "10.5.3.50",
    "192.168.8.19",
    "10.5.3.241",
]

# ========== APPLICATION DEFINITION ==========
INSTALLED_APPS = [
    'whitenoise.runserver_nostatic',  # WhiteNoise serves static files under runserver too (compression + cache headers)
    'modeltranslation',          # must come before django.contrib.admin
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'django.contrib.sitemaps',
    'Home',
    'OurClients',
    'Places',
    'ClientRequests',
    'Hotels',
    'Invoices',
    'EmailSetup',
    'django_ckeditor_5',
    'seo',                       # robots.txt, llms.txt, canonical/OG defaults, JSON-LD, IndexNow
    'safaris',                   # landing pages (Kenya, Tanzania, Uganda, cruises...) + enquiry form
]

# ========== MIDDLEWARE ==========
# WhiteNoiseMiddleware MUST sit above (before) GZipMiddleware here. Middleware
# order = wrapping order: entries earlier in this list wrap entries later in
# it. With GZip listed before WhiteNoise, every response WhiteNoise serves
# for a static file (including these mp4s) used to still pass back up
# through GZipMiddleware.process_response(). GZipMiddleware compresses ANY
# response with no existing Content-Encoding -- it doesn't check status code
# or content type -- so it was re-gzipping already-served video streams and,
# for the Range/partial-content requests browsers issue for <video>
# scrubbing/streaming, colliding with WhiteNoise's own Content-Range/
# Content-Length handling. That collision is the 500. It's DEBUG-shaped
# (rather than a plain, consistent failure) because request handling paths
# for range/conditional GETs differ subtly enough between the two that one
# happens to dodge it and the other doesn't -- the actual bug is this
# ordering, not DEBUG itself.
# With WhiteNoise listed first, it returns its response immediately without
# ever calling down into GZipMiddleware, so static/video responses skip
# GZip entirely (which is correct anyway: WhiteNoise already does its own,
# smarter compression for static files).
MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'seo.middleware.CanonicalHostMiddleware',
    # SmartGZip wraps WhiteNoise so static CSS/JS are compressed too, but only
    # compresses text-like 200 responses (never videos or Range/206 replies).
    'DaySafaris.middleware.SmartGZipMiddleware',
    'whitenoise.middleware.WhiteNoiseMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'seo.middleware.LegacyLanguageRedirectMiddleware',
    'seo.locale.EnglishLocaleMiddleware',
    'ClientRequests.antispam.CurrentRequestMiddleware',
    'seo.middleware.LowercaseRedirectMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    'seo.middleware.RobotsHeaderMiddleware',
    'seo.middleware.SecurityHeadersMiddleware',
]

ROOT_URLCONF = 'DaySafaris.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'builtins': ['safaris.templatetags.safari'],
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
                'Home.context_processors.ads_context',
                'Home.context_processors.footer_gallery',
                'Home.context_processors.mega_menu',
                'Home.context_processors.lead_popup',
                'Home.context_processors.christmas',
                'Home.context_processors.animations',
                'safaris.context_processors.nav',
                'seo.context_processors.seo',
            ],
        },
    },
]

WSGI_APPLICATION = 'DaySafaris.wsgi.application'

# ========== DATABASE ==========
DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': config('DB_PATH', default=str(BASE_DIR / 'db.sqlite3')),
        'CONN_MAX_AGE': 60,
        'OPTIONS': {
            'timeout': 10,
            'init_command': 'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;',
        },
    }
}


# (To use PostgreSQL/MySQL instead of SQLite, define DATABASES from environment variables.
#  Never put database passwords in this file.)

# CACHE
# NOTE: LocMemCache is ISOLATED PER WORKER PROCESS. On Passenger/gunicorn
# with more than one worker, a save in the admin only clears the cache in
# whichever process handled that request -- every other process keeps a
# stale copy indefinitely (edits appear to randomly "not take"). FileBasedCache
# is shared across all processes on the same machine, at no extra hosting
# cost. Swap for Redis/Memcached if available for better performance at
# higher traffic -- same "shared across processes" requirement either way.
CACHES = {
    'default': {
        # In-memory cache on your own computer (fastest); shared file cache in production (many worker processes).
        'BACKEND': 'django.core.cache.backends.locmem.LocMemCache' if DEBUG else 'django.core.cache.backends.filebased.FileBasedCache',
        'LOCATION': str(BASE_DIR / 'var' / 'django_cache'),
        'TIMEOUT': 300,  # 5 minutes default
        'OPTIONS': {
            'MAX_ENTRIES': 1000,
        }
    }
}

# ========== PASSWORD VALIDATION ==========
AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]

# ========== INTERNATIONALIZATION ==========
LANGUAGE_CODE = 'en'

LANGUAGES = [
    ('en', _('English')),
    ('sw', _('Swahili')),
    ('fr', _('French')),
    ('de', _('German')),
    ('es', _('Spanish')),
    ('it', _('Italian')),
]

# Database content (packages, hotels, blog...) is translated per language with django-modeltranslation.
# English is the source language; any missing translation falls back to English.
import warnings
warnings.filterwarnings('ignore', message=r'Index name .* exceeds 30 characters', module=r'modeltranslation\.translator')
MODELTRANSLATION_DEFAULT_LANGUAGE = 'en'
MODELTRANSLATION_FALLBACK_LANGUAGES = ('en',)
MODELTRANSLATION_CUSTOM_FIELDS = ('CKEditor5Field',)

LOCALE_PATHS = [
    BASE_DIR / 'locale',
]

TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True

# ========== STATIC FILES CONFIGURATION ==========

# URL to use when referring to static files
STATIC_URL = '/static/'

# Directory where static files will be collected for production
STATIC_ROOT = BASE_DIR / 'staticfiles'
STATIC_ROOT.mkdir(exist_ok=True)

# Directories where Django will look for static files
STATICFILES_DIRS = [
    BASE_DIR / 'static',           # site theme (css/js/images)
    BASE_DIR / 'Home' / 'static',  # legacy static folder (videos, logos)
]

# Storages (Django 5.1+ ignores STATICFILES_STORAGE; STORAGES is the setting).
# Static keeps the plain storage (works with or without `collectstatic`);
# uploads are auto-optimised by DaySafaris.storage.OptimizedMediaStorage.
STORAGES = {
    'default': {'BACKEND': 'DaySafaris.storage.OptimizedMediaStorage'},
    'staticfiles': {'BACKEND': 'django.contrib.staticfiles.storage.StaticFilesStorage'},
}

# ========== WHITENOISE CONFIGURATION ==========
# These settings help serve video files properly

# Allow WhiteNoise to find files in STATICFILES_DIRS
WHITENOISE_USE_FINDERS = True

# Don't auto-refresh in production (set to False for performance)
WHITENOISE_AUTOREFRESH = False

# Allow missing files without breaking
WHITENOISE_MANIFEST_STRICT = False

# Allow video files from any origin
WHITENOISE_ALLOW_ALL_ORIGINS = True

# Cache static files for 1 year
WHITENOISE_MAX_AGE = 31536000

# ========== MIME TYPES FOR VIDEOS ==========
# This ensures video files are recognized correctly

mimetypes.add_type("video/mp4", ".mp4", True)
mimetypes.add_type("video/webm", ".webm", True)
mimetypes.add_type("video/ogg", ".ogv", True)
mimetypes.add_type("video/quicktime", ".mov", True)
mimetypes.add_type("video/x-msvideo", ".avi", True)

# ========== MEDIA FILES ==========
# For user-uploaded files
MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'

# Whether Django itself serves /media/ uploads (via django.views.static.serve,
# wired explicitly in urls.py). Defaults to True so uploads work out of the box
# on shared/Passenger/cPanel hosting with NO extra web-server config, in BOTH
# DEBUG=True and DEBUG=False.
#
# Set to False ONLY once your web server (nginx/Apache) or a CDN is confirmed
# to serve MEDIA_ROOT directly — that's more efficient at scale, but uploads
# will 404 again if you flip this off before that's actually in place.
SERVE_MEDIA_VIA_DJANGO = config('SERVE_MEDIA_VIA_DJANGO', default=True, cast=bool)

# ========== UPLOAD SIZE LIMITS ==========
# Django enforces this BEFORE any per-field/form validator ever runs, so it
# must be >= the largest per-field limit used anywhere in the project
# (see Home/validators.py) or uploads get rejected with no useful error.
FILE_UPLOAD_MAX_MEMORY_SIZE = 64 * 1024 * 1024   # 64MB
DATA_UPLOAD_MAX_MEMORY_SIZE = 64 * 1024 * 1024   # 64MB

# ========== CKEDITOR 5 (rich text for Blog/Package/Destination content) ==========
# Using CKEditor 5 (django-ckeditor-5) instead of the legacy CKEditor 4 bundled
# with django-ckeditor, which is end-of-life and has unfixed security issues.
CKEDITOR_5_FILE_STORAGE = 'django.core.files.storage.FileSystemStorage'
CKEDITOR_5_UPLOAD_PATH = 'ckeditor_uploads/'
CKEDITOR_5_CONFIGS = {
    'default': {
        'toolbar': [
            'heading', '|',
            'bold', 'italic', 'underline', 'strikethrough', '|',
            'bulletedList', 'numberedList', 'blockQuote', '|',
            'alignment', '|',
            'link', 'insertImage', 'insertTable', 'horizontalLine', '|',
            'undo', 'redo', '|',
            'sourceEditing',
        ],
        'heading': {
            'options': [
                {'model': 'paragraph', 'title': 'Paragraph', 'class': 'ck-heading_paragraph'},
                {'model': 'heading1', 'view': 'h1', 'title': 'Heading 1', 'class': 'ck-heading_heading1'},
                {'model': 'heading2', 'view': 'h2', 'title': 'Heading 2', 'class': 'ck-heading_heading2'},
                {'model': 'heading3', 'view': 'h3', 'title': 'Heading 3', 'class': 'ck-heading_heading3'},
                {'model': 'heading4', 'view': 'h4', 'title': 'Heading 4', 'class': 'ck-heading_heading4'},
            ]
        },
        'image': {
            'toolbar': ['imageTextAlternative', '|', 'imageStyle:alignLeft', 'imageStyle:full', 'imageStyle:alignRight'],
        },
        'table': {
            'contentToolbar': ['tableColumn', 'tableRow', 'mergeTableCells'],
        },
    },
}

# ========== AUTHENTICATION ==========
LOGIN_URL = 'login'
LOGOUT_REDIRECT_URL = 'home'

# ========== DEFAULT FIELD ==========
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# ========== CSRF CONFIGURATION ==========
CSRF_TRUSTED_ORIGINS = [
    'https://daysafarisadventures.co.ke',
    'http://daysafarisadventures.co.ke',
    'https://www.daysafarisadventures.co.ke',
    'http://www.daysafarisadventures.co.ke',
]

CSRF_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_HTTPONLY = False
CSRF_COOKIE_SAMESITE = 'Lax'

# ========== EMAIL CONFIGURATION (Brevo) ==========
EMAIL_BACKEND = config('EMAIL_BACKEND', default='django.core.mail.backends.smtp.EmailBackend')
EMAIL_HOST = config('EMAIL_HOST', default='smtp-relay.brevo.com')
EMAIL_PORT = config('EMAIL_PORT', default=587)
EMAIL_USE_TLS = config('EMAIL_USE_TLS', default=True)
EMAIL_HOST_USER = config('EMAIL_HOST_USER', default='')
EMAIL_HOST_PASSWORD = config('EMAIL_HOST_PASSWORD', default='')
DEFAULT_FROM_EMAIL = config('DEFAULT_FROM_EMAIL', default='noreply@daysafarisadventures.co.ke')
EMAIL_FROM_NAME = config('EMAIL_FROM_NAME', default='Day Safaris Adventures')
BREVO_API_KEY = config('BREVO_API_KEY', default='')
# CRM webhook that receives every genuine website lead (empty = off). Keep the URL in .env: it is a secret.
CRM_WEBHOOK_URL = '' if 'test' in __import__('sys').argv else config('CRM_WEBHOOK_URL', default='')   # never fires during tests

# ========== ERROR LOGGING ==========
# With DEBUG=False and no handler500/500.html previously defined, unhandled
# exceptions were falling through to Django's bare hardcoded error page
# (the plain "text/html; charset=iso-8859-1" response with no details) and
# the actual traceback was going nowhere visible. This writes every 500
# traceback to a file so it can actually be read after a failed request.
LOG_DIR = BASE_DIR / 'logs'
LOG_DIR.mkdir(exist_ok=True)

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'verbose': {
            'format': '{asctime} {levelname} {name} {message}',
            'style': '{',
        },
    },
    'handlers': {
        'error_file': {
            'level': 'ERROR',
            'class': 'logging.FileHandler',
            'filename': LOG_DIR / 'django-error.log',
            'formatter': 'verbose',
        },
        # Audit trail of everything written through the hotels API (who/what/when)
        'hotels_api_file': {
            'level': 'INFO',
            'class': 'logging.FileHandler',
            'filename': LOG_DIR / 'hotels-api.log',
            'formatter': 'verbose',
        },
    },
    'loggers': {
        'hotels.api': {
            'handlers': ['hotels_api_file'],
            'level': 'INFO',
            'propagate': False,
        },
        'django.request': {
            'handlers': ['error_file'],
            'level': 'ERROR',
            'propagate': True,
        },
        'django': {
            'handlers': ['error_file'],
            'level': 'ERROR',
            'propagate': True,
        },
    },
}

# ========== PRODUCTION SECURITY (active when DEBUG is off) ==========
if not DEBUG:
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = config('SECURE_HSTS_SECONDS', default=31536000, cast=int)
    SECURE_HSTS_INCLUDE_SUBDOMAINS = False
    SECURE_CONTENT_TYPE_NOSNIFF = True
    SECURE_REFERRER_POLICY = 'strict-origin-when-cross-origin'
    # Every http:// visit is redirected to https:// (the host reports the scheme correctly; set SECURE_SSL_REDIRECT=False
    # in .env only if a redirect loop ever appears).
    SECURE_SSL_REDIRECT = config('SECURE_SSL_REDIRECT', default=True, cast=bool)
    if config('TRUST_PROXY_SSL_HEADER', default=False, cast=bool):
        SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')


# ========== SEO ==========
# The one public address search engines should index (no trailing slash). Everything canonical is built from it.
SITE_URL = config('SITE_URL', default='https://daysafarisadventures.co.ke').rstrip('/')
SITE_ORIGIN = SITE_URL
SEO_SITE_NAME = 'Day Safaris Adventures'
SEO_SLOGAN = 'Where Everyday is An Exploration'
SEO_DESCRIPTION = ('Day Safaris Adventures is a Nairobi-based destination management company offering tailor-made safaris, '
                   'trekking, cruises, beach holidays, hotels and travel services across East Africa and beyond.')
SEO_EMAIL = config('SEO_EMAIL', default='info@daysafarisadventures.co.ke')
SEO_PHONE = config('SEO_PHONE', default='+254759379600')
SEO_CITY, SEO_COUNTRY = 'Nairobi', 'KE'
SEO_AREA_SERVED = ['Kenya', 'Tanzania', 'Uganda', 'Rwanda', 'South Africa']
SEO_CURRENCIES = 'KES, USD'
SEO_LOGO = '/static/img/android-chrome-512x512.png'
SEO_DEFAULT_OG_IMAGE = '/static/images/og-default.jpg'      # 1200x630
# Social profiles for the Organization "sameAs" list. Override with SOCIAL_PROFILES in .env (comma separated).
SOCIAL_PROFILES = [u.strip() for u in config('SOCIAL_PROFILES', default=(
    'https://www.facebook.com/profile.php?id=1481097984,https://www.instagram.com/day_safaris,'
    'https://www.tiktok.com/@daysafarisadventures,https://x.com/dayssafaris,https://g.page/r/CZJs5SyNuHl5EBM/review')).split(',') if u.strip()]
# IndexNow (Bing, Yandex...): any 8-128 character letters/digits/dashes. Leave empty to switch the pings off.
INDEXNOW_KEY = config('INDEXNOW_KEY', default='')

# Search-engine site verification (public tokens shown in Bing Webmaster Tools / Search Console; override in .env if they change)
BING_SITE_VERIFICATION = config('BING_SITE_VERIFICATION', default='FB67A03642BB6A7E28C25C3C010798EF')
