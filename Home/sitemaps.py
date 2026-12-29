from django.contrib.sitemaps import Sitemap
from django.urls import reverse

from Hotels.models import Hotel
from Home.models import Blogs, Guide, Trekking
from Places.models import AwesomePackages, Destinations


class _Base(Sitemap):
    protocol = 'https'
    i18n = True            # one entry per language, with hreflang alternates
    alternates = True
    x_default = True

    def get_domain(self, site=None):
        """Always the one canonical host (SITE_URL), whatever host the sitemap was fetched from."""
        from urllib.parse import urlsplit
        from django.conf import settings
        return urlsplit(settings.SITE_URL).netloc


class StaticPagesSitemap(_Base):
    priority = 0.8
    changefreq = 'weekly'
    names = ['home', 'about', 'services', 'packages', 'east_africa_tours', 'south_africa_tours',
             'west_africa_tours', 'international_tours', 'african_wildlife_tours', 'holiday_tailor_made_tours',
             'airport_transfers', 'travel_partnerships', 'cruises', 'airline', 'gallary', 'blog', 'brochures',
             'faq', 'socials', 'contact', 'hotels', 'legal_notice', 'privacy_policy', 'terms_and_conditions', 'cookie_policy', 'sitemap_page', 'booking_create', 'trekking_kenya', 'trekking_kilimanjaro',
             'trekking_meru', 'trekking_longonot', 'trekking_suswa']

    def items(self):
        return self.names

    def location(self, name):
        return reverse(name)


class PackagesSitemap(_Base):
    priority, changefreq = 0.9, 'weekly'

    def items(self):
        return AwesomePackages.objects.exclude(slug__isnull=True).exclude(slug='')

    def location(self, obj):
        return reverse('package_detail', args=[obj.slug])

    def lastmod(self, obj):
        return obj.updated_at or obj.created_at


class DestinationsSitemap(_Base):
    priority, changefreq = 0.8, 'monthly'

    def items(self):
        return Destinations.objects.all()

    def location(self, obj):
        return reverse('destination_detail', args=[obj.pk])


class TrekkingSitemap(_Base):
    priority, changefreq = 0.8, 'monthly'

    def items(self):
        return Trekking.objects.all()

    def location(self, obj):
        return reverse('kili_detail', args=[obj.pk])


class BlogSitemap(_Base):
    priority, changefreq = 0.6, 'weekly'

    def items(self):
        return Blogs.objects.exclude(slug__isnull=True).exclude(slug='')

    def location(self, obj):
        return reverse('blog_detail', args=[obj.slug])

    def lastmod(self, obj):
        return obj.updated_at or obj.published_date


class GuidesSitemap(_Base):
    priority, changefreq = 0.5, 'monthly'

    def items(self):
        return Guide.objects.filter(is_active=True)

    def location(self, obj):
        return reverse('guide_detail', args=[obj.slug])


class LandingSitemap(_Base):
    priority, changefreq = 0.9, 'weekly'

    def items(self):
        from safaris.content import LANDING_PAGES
        return [p['slug'] for p in LANDING_PAGES]

    def location(self, slug):
        return reverse(f'landing_{slug}')


class HotelsSitemap(_Base):
    priority, changefreq = 0.8, 'weekly'

    def items(self):
        return Hotel.objects.filter(is_published=True)

    def location(self, obj):
        return reverse('hotel_detail', args=[obj.slug])

    def lastmod(self, obj):
        return obj.updated_at


sitemaps = {
    'pages': StaticPagesSitemap, 'packages': PackagesSitemap, 'destinations': DestinationsSitemap,
    'trekking': TrekkingSitemap, 'hotels': HotelsSitemap, 'blog': BlogSitemap, 'guides': GuidesSitemap, 'landing': LandingSitemap,
}
