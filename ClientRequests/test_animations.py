from django.core.cache import cache
from django.test import TestCase

from Home.models import SiteAnimation


class GiraffeSwitchTests(TestCase):
    def setUp(self):
        cache.clear()

    def home(self):
        cache.clear()
        return self.client.get('/en/', secure=True).content.decode()

    def test_off_by_default_nothing_on_the_page(self):
        h = self.home()
        self.assertNotIn('data-giraffe', h)
        self.assertNotIn('giraffe-hero.js', h)
        self.assertNotIn('giraffe-stage', h)

    def test_switch_on_adds_hero_walker_and_the_section_under_the_gorilla(self):
        SiteAnimation.objects.create(giraffe=True)
        h = self.home()
        self.assertEqual(h.count('data-giraffe'), 2)                       # hero + full-width section
        self.assertIn('giraffe-hero.js', h)
        self.assertLess(h.index('forest-feature'), h.index('giraffe-stage'))   # directly after the Uganda / Bwindi section
        self.assertLess(h.index('giraffe-layer'), h.index('class="hero-inner"'))
        SiteAnimation.objects.update(giraffe=False)
        SiteAnimation.objects.get().save()                                 # saving clears the cache
        self.assertNotIn('data-giraffe', self.home())

    def test_single_row_and_admin_registration(self):
        SiteAnimation.objects.create(giraffe=True)
        SiteAnimation.objects.create(giraffe=False)
        self.assertEqual(SiteAnimation.objects.count(), 1)
        from django.contrib import admin
        self.assertIn(SiteAnimation, admin.site._registry)
