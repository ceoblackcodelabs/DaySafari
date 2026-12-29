import re
from unittest import mock

from django.core.cache import cache
from django.test import RequestFactory, TestCase, override_settings

from seo.templatetags.seo_extras import faq_jsonld, seo_description, seo_title
from seo import views as seo_views, signals


class SeoEndpointTests(TestCase):
    def setUp(self):
        cache.clear()
        self.get = lambda url, **kw: self.client.get(url, secure=True, **kw)

    def test_robots_allows_search_and_ai_crawlers_and_points_at_the_sitemap(self):
        r = self.get('/robots.txt')
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r['Content-Type'].startswith('text/plain'))
        body = r.content.decode()
        for bot in ('Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User',
                    'PerplexityBot', 'Perplexity-User', 'Applebot', 'Google-Extended'):
            self.assertIn(f'User-agent: {bot}', body)
        for path in ('/admin/', '/accounts/', '/api/', '/search/'):
            self.assertIn(f'Disallow: {path}', body)
        self.assertIn('Sitemap: https://daysafarisadventures.co.ke/sitemap.xml', body)

    def test_sitemap_is_valid_xml_with_pages_and_lastmod(self):
        r = self.get('/sitemap.xml')
        self.assertEqual(r.status_code, 200)
        xml = r.content.decode()
        self.assertIn('<urlset', xml)
        self.assertIn('https://daysafarisadventures.co.ke/', xml)
        self.assertNotIn('/accounts/', xml)

    def test_llms_txt_follows_the_standard_layout(self):
        r = self.get('/llms.txt')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r['Content-Type'], 'text/plain; charset=utf-8')
        body = r.content.decode()
        self.assertTrue(body.startswith('# Day Safaris Adventures'))
        self.assertIn('\n> ', body)
        self.assertIn('## Key pages', body)
        self.assertRegex(body, r'- \[Home\]\(https://daysafarisadventures\.co\.ke/\)')

    def test_canonical_drops_tracking_parameters_but_keeps_page(self):
        h = self.get('/faq/?utm_source=x&fbclid=1&gclid=2&page=2').content.decode()
        self.assertIn('<link rel="canonical" href="https://daysafarisadventures.co.ke/faq/?page=2">', h)
        self.assertIn('property="og:url" content="https://daysafarisadventures.co.ke/faq/?page=2"', h)

    def test_open_graph_and_twitter_tags_are_complete(self):
        h = self.get('/').content.decode()
        for needle in ('og:site_name', 'og:type', 'og:title', 'og:description', 'og:url', 'og:image"', 'og:image:width" content="1200"',
                       'og:image:height" content="630"', 'og:image:alt', 'og:locale" content="en_US"', 'twitter:card" content="summary_large_image"',
                       'twitter:title', 'twitter:description', 'twitter:image'):
            self.assertIn(needle, h, needle)
        self.assertIn('max-image-preview:large', h)

    def test_json_ld_organization_everywhere_website_only_on_home(self):
        home = self.get('/').content.decode()
        inner = self.get('/faq/').content.decode()
        self.assertIn('"@type":"TravelAgency"', home)
        self.assertIn('"@type":"WebSite"', home)
        self.assertNotIn('"@type":"WebSite"', inner)
        self.assertIn('"@type":"BreadcrumbList"', inner)
        self.assertIn('"@type":"FAQPage"', inner)
        self.assertIn('tiktok.com', home)      # sameAs comes from settings

    def test_private_paths_get_noindex_header(self):
        self.assertEqual(self.get('/admin/login/')['X-Robots-Tag'], 'noindex, nofollow')
        self.assertNotIn('X-Robots-Tag', self.get('/'))

    def test_uppercase_duplicates_redirect_but_real_mixed_case_routes_work(self):
        r = self.get('/Blog/')
        self.assertEqual(r.status_code, 301)
        self.assertEqual(r['Location'], '/blog/')
        self.assertEqual(self.get('/trekking/Mt-Kenya/').status_code, 200)

    def test_www_redirects_to_the_one_canonical_host(self):
        r = self.client.get('/faq/?page=2', secure=True, HTTP_HOST='www.daysafarisadventures.co.ke')
        self.assertEqual(r.status_code, 301)
        self.assertEqual(r['Location'], 'https://daysafarisadventures.co.ke/faq/?page=2')


class SeoHelperTests(TestCase):
    def test_title_and_description_are_capped_cleanly(self):
        long_title = 'Kenya Safari Packages from Nairobi: Masai Mara, Amboseli and Beyond | Day Safaris Adventures'
        out = seo_title(long_title)
        self.assertLessEqual(len(out), 60)
        self.assertNotIn('Day Safaris Adventures', out)
        self.assertEqual(seo_title('Blog | Day Safaris Adventures'), 'Blog | Day Safaris Adventures')
        self.assertLessEqual(len(seo_description('word ' * 100)), 155)
        self.assertEqual(seo_description('short text'), 'short text')

    def test_faq_jsonld_reads_details_blocks(self):
        html = '<details class="x"><summary>Where are you?<span>+</span></summary><p>In <b>Nairobi</b>.</p></details>'
        out = faq_jsonld(html)
        self.assertIn('"@type":"FAQPage"', out)
        self.assertIn('"name":"Where are you?"', out)
        self.assertIn('"text":"In Nairobi."', out)
        self.assertEqual(faq_jsonld('<p>none</p>'), '')


class IndexNowTests(TestCase):
    def test_key_file_only_when_configured(self):
        rf = RequestFactory()
        with override_settings(INDEXNOW_KEY=''):
            with self.assertRaises(Exception):
                seo_views.indexnow_key(rf.get('/x.txt'))
        with override_settings(INDEXNOW_KEY='abc12345'):
            self.assertEqual(seo_views.indexnow_key(rf.get('/abc12345.txt')).content, b'abc12345')

    def test_ping_posts_every_language_url_and_never_raises(self):
        with override_settings(INDEXNOW_KEY='abc12345'):
            with mock.patch('seo.signals.urllib.request.urlopen') as op:
                signals.ping(['https://daysafarisadventures.co.ke/blog/x/'])
                self.assertEqual(op.call_count, 1)
            with mock.patch('seo.signals.urllib.request.urlopen', side_effect=OSError('down')):
                signals.ping(['https://daysafarisadventures.co.ke/blog/x/'])     # swallowed
        with override_settings(INDEXNOW_KEY=''):
            with mock.patch('seo.signals.urllib.request.urlopen') as op:
                signals.ping(['https://x'])
                op.assert_not_called()


class SiteVerificationTests(TestCase):
    def test_bing_verification_meta_tag_is_on_the_home_page(self):
        h = self.client.get('/', secure=True).content.decode()
        self.assertIn('<meta name="msvalidate.01" content="FB67A03642BB6A7E28C25C3C010798EF">', h)


class SecurityHardeningTests(TestCase):
    def test_headers_present(self):
        r = self.client.get('/robots.txt')
        self.assertIn("frame-ancestors 'self'", r['Content-Security-Policy'])
        self.assertIn('camera=()', r['Permissions-Policy'])

    def test_login_is_throttled(self):
        from django.core.cache import cache
        cache.clear()
        codes = [self.client.post('/admin/login/', {'username': 'x', 'password': 'y'}).status_code for _ in range(10)]
        self.assertEqual(codes[-1], 429)
        self.assertNotIn(429, codes[:8])
        cache.clear()

    def test_bad_schema_markup_cannot_break_out(self):
        from django.template import Context, Template
        from types import SimpleNamespace as NS
        blog = NS(schema_markup='{"a":"</script><script>alert(1)</script>"}')
        out = Template('{% load seo_extras %}{% article_jsonld blog %}').render(Context({'blog': blog}))
        self.assertEqual(out.count('<script'), 1)
        self.assertEqual(out.count('</script>'), 1)


class CsvSafetyTests(TestCase):
    def test_formula_cells_are_neutralised(self):
        from DaySafaris.csvsafe import safe_row
        self.assertEqual(safe_row(['=1+1', '+254', 'ok', 5]), ["'=1+1", "'+254", 'ok', 5])
