from django.shortcuts import render, get_object_or_404
from django.views.generic import TemplateView, ListView, DetailView
from django.db.models import Prefetch, Q, Count
from django.db.models.functions import Random
from django.utils.html import strip_tags
from django.core.cache import cache
from django.shortcuts import redirect
from django.contrib import messages
from django.utils.translation import gettext as _
from django.conf import settings
from django.core.cache import cache
from .models import (
    Brochure, Services, GalleryCategory, Gallery,
    Testimonials, Blogs, BlogCategory, Offer, Trekking, ItineraryTreking,
    Ad, AboutImage, HeroSlide, Guide
)
from Places.models import Destinations, DestinationsCategory, AwesomePackages, IncluisiveExcluisive
from ClientRequests.forms import BookingsForm
from ClientRequests.antispam import AntiSpamViewMixin
from .forms import TrekkingBookingForm
from EmailSetup.utils import send_booking_confirmation, handle_new_lead
import threading

import logging

logger = logging.getLogger(__name__)


class HomeView(AntiSpamViewMixin, ListView):
    """Homepage with optimized queries and caching"""
    antispam_scope = 'home-booking'
    model = Services
    context_object_name = 'services'
    template_name = 'Home/index.html'
    paginate_by = None

    def get_queryset(self):
        """Return only necessary fields for services"""
        return Services.objects.only('id', 'name', 'icon', 'description')[:6]

    def get(self, request, *args, **kwargs):
        self.object_list = self.get_queryset()
        context = self.get_context_data(**kwargs)

        initial_data = {}
        if request.user.is_authenticated:
            user = request.user
            initial_data.update({
                'name': user.get_full_name() or user.username,
                'email': user.email,
            })
            if hasattr(user, 'phone') and user.phone:
                initial_data['phone'] = user.phone

        context['booking_form'] = BookingsForm(initial=initial_data)
        from datetime import date
        from django.core.paginator import Paginator
        from django.db.models import Q
        today = date.today()
        offers = Offer.objects.filter(is_active=True).filter(Q(end_date__isnull=True) | Q(end_date__gte=today))
        offers = list(offers[:30])
        context['offers_page'] = offers
        context['offers_row1'], context['offers_row2'] = (offers[0::2], offers[1::2]) if len(offers) > 2 else (offers, [])
        return self.render_to_response(context)

    def post(self, request, *args, **kwargs):
        form = BookingsForm(request.POST)

        if not form.is_valid() and form.spam_detected:
            return self.form_invalid(form)  # AntiSpamViewMixin: strike + 400

        if form.is_valid():
            booking = form.save(commit=False)

            if request.user.is_authenticated:
                booking.client = request.user
                if not booking.name:
                    booking.name = request.user.get_full_name() or request.user.username
                if not booking.email:
                    booking.email = request.user.email
            else:
                booking.client = None

            booking.save()

            handle_new_lead(booking, send_booking_confirmation)

            messages.success(
                request,
                _("Thank you %(name)s! Your booking request has been submitted successfully. "
                  "We will contact you within 24 hours.") % {'name': booking.name}
            )
            return redirect('home')

        for field, errors in form.errors.items():
            for error in errors:
                messages.error(request, f"{field}: {error}")

        self.object_list = self.get_queryset()
        context = self.get_context_data(**kwargs)
        context['booking_form'] = form
        return self.render_to_response(context)

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)

        # Try to get cached data
        cache_key = f'home_context_data_{self.request.user.is_authenticated}'
        cached_data = cache.get(cache_key)

        if cached_data:
            context.update(cached_data)
            self._vary(context)
            return context

        # Services already in object_list
        services = self.object_list
        context['services1'] = services[:3]
        context['services2'] = services[3:]

        # Categories
        categories = DestinationsCategory.objects.only(
            'id', 'location', 'category', 'image', 'image_orientation'
        ).all()
        context['categories'] = categories

        # Destinations - optimized with prefetch
        destinations_query = Destinations.objects.select_related('category').only(
            'id', 'name', 'image', 'price', 'category__id',
            'category__image_orientation'
        )

        # Get all destinations for "All" tab
        all_destinations = destinations_query[:8]
        context['tab_destinations'] = {
            'all': self._organize_destinations(all_destinations)
        }

        # Add category-specific destinations
        for category in categories:
            cat_destinations = destinations_query.filter(category=category)[:8]
            context['tab_destinations'][category.id] = self._organize_destinations(cat_destinations)

        # Packages with only necessary fields - FIXED: use star_rating not starRating
        context['awesome_packages'] = list(AwesomePackages.objects.exclude(slug__isnull=True).order_by('-id')[:12])

        # Testimonials
        context['testimonials'] = list(Testimonials.objects.only(
            'id', 'name', 'image', 'feedback', 'location', 'star_rating'
        ).order_by('-id')[:12])

        # Blogs
        context['blogs'] = list(Blogs.objects.only(
            'id', 'title', 'image', 'published_date', 'author', 'slug'
        ).order_by('-published_date')[:6])

        # About section images (looping slideshow) - falls back to the
        # static default image in the template if none are uploaded yet
        context['about_images'] = list(AboutImage.objects.filter(
            is_active=True
        ).only('id', 'image', 'caption')[:12])

        # Hero carousel slides - falls back to the hardcoded static
        # slides in the template if none are uploaded yet
        context['hero_slides'] = list(HeroSlide.objects.filter(
            is_active=True
        ).only(
            'id', 'media_type', 'image', 'video', 'fallback_image',
            'eyebrow_text', 'title', 'subtitle', 'button_text', 'button_url'
        )[:10])

        # Cache data for 15 minutes (only for non-authenticated users)
        if not self.request.user.is_authenticated:
            cache_data = {
                k: v for k, v in context.items()
                if k in ['services1', 'services2', 'categories',
                       'tab_destinations', 'awesome_packages',
                       'testimonials', 'blogs', 'about_images', 'hero_slides']
            }
            cache.set(cache_key, cache_data, 900)

        self._vary(context)
        return context

    @staticmethod
    def _vary(context):
        """Every visit shows a different mix: hero slides and pictures are shuffled, packages, reviews and posts are
        drawn from a bigger pool (the pool is cached; the draw is not)."""
        import random
        for key in ('hero_slides', 'about_images'):
            items = list(context.get(key) or [])
            random.shuffle(items)
            context[key] = items
        for key, n in (('awesome_packages', 4), ('testimonials', 6), ('blogs', 3)):
            pool = list(context.get(key) or [])
            context[key] = random.sample(pool, min(n, len(pool)))

    def _organize_destinations(self, destinations):
        """Organize destinations with proper orientation"""
        if not destinations:
            return self._empty_destination_layout()

        portrait = []
        landscape = []

        for dest in destinations:
            if hasattr(dest, 'category') and dest.category.image_orientation == 'portrait':
                portrait.append(dest)
            else:
                landscape.append(dest)

        layout = self._empty_destination_layout()

        if portrait:
            layout['portrait'] = portrait[0]

        landscape_positions = ['landscape_1', 'landscape_2', 'landscape_3',
                              'landscape_4', 'landscape_5', 'landscape_6', 'landscape_7']

        available_landscapes = landscape.copy()
        if portrait and portrait[0] in available_landscapes:
            available_landscapes.remove(portrait[0])

        for i, pos in enumerate(landscape_positions[:7]):
            if i < len(available_landscapes):
                layout[pos] = available_landscapes[i]

        return layout

    def _empty_destination_layout(self):
        """Return empty destination layout"""
        return {f'landscape_{i}': None for i in range(1, 8)} | {'portrait': None}


class SocialsView(TemplateView):
    template_name = 'Home/socials.html'


class FAQView(TemplateView):
    template_name = 'Home/faq.html'

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context['testimonials'] = Testimonials.objects.only(
            'id', 'name', 'image', 'feedback'
        ).order_by('-id')[:6]
        return context


class AboutView(ListView):
    model = Services
    context_object_name = 'services'
    template_name = 'Home/about.html'

    def get_queryset(self):
        return Services.objects.only('id', 'name', 'icon', 'description')[:6]

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        services = self.object_list
        context['services1'] = services[:3]
        context['services2'] = services[3:]
        context['guides'] = list(Guide.objects.filter(is_active=True)[:12])

        cache_key = 'about_context_data'
        cached = cache.get(cache_key)
        if cached is None:
            cached = {
                'about_images': list(
                    AboutImage.objects.filter(is_active=True).only('id', 'image', 'caption')[:12]
                ),
            }
            cache.set(cache_key, cached, 900)
        context.update(cached)
        return context


class ServicesView(ListView):
    model = Services
    template_name = 'Home/services.html'

    def get_queryset(self):
        return Services.objects.only('id', 'name', 'icon', 'description')[:6]

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        services = self.object_list
        context['services1'] = services[:3]
        context['services2'] = services[3:]
        context['testimonials'] = Testimonials.objects.only(
            'id', 'name', 'feedback'
        ).order_by('-id')[:6]
        return context


class CruisesView(ListView):
    model = Services
    template_name = 'Home/cruises.html'

    def get_queryset(self):
        return Services.objects.only('id', 'name', 'icon', 'description')[:6]

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        services = self.object_list
        context['services1'] = services[:3]
        context['services2'] = services[3:]

        # Optimized cruise query - FIXED: use 'inclusions' instead of 'incluisiveexcluisive_set'
        cruise_qs = AwesomePackages.objects.filter(
            category="Cruises"
        ).prefetch_related(
            Prefetch(
                'inclusions',  # Changed from 'incluisiveexcluisive_set' to 'inclusions'
                queryset=IncluisiveExcluisive.objects.only('id', 'name', 'is_inclusive', 'package')
            )
        ).order_by('?')[:3]

        context["cruise_carousels"] = cruise_qs
        context['awesome_packages'] = AwesomePackages.objects.filter(category="Cruises").exclude(slug__isnull=True)

        return context


class BlogsView(ListView):
    model = Blogs
    context_object_name = "blogs"
    template_name = 'Blogs/blogs.html'
    paginate_by = 10

    def get_queryset(self):
        qs = Blogs.objects.select_related('category').only(
            'id', 'title', 'image', 'content', 'published_date',
            'author', 'slug', 'category__name', 'category__slug'
        ).order_by('-published_date')
        slug = self.request.GET.get('category')
        return qs.filter(category__slug=slug) if slug else qs

    def get_context_data(self, **kwargs):
        from django.db.models import Count
        context = super().get_context_data(**kwargs)
        page = context['blogs']
        context['categories'] = BlogCategory.objects.annotate(n=Count('posts')).filter(n__gt=0)
        context['active_category'] = self.request.GET.get('category', '')
        for b in page:
            b.reading_time = max(1, round(len(strip_tags(b.content or '').split()) / 200))
        # the newest post is shown large on the first page
        context['featured'] = page[0] if page and not context['page_obj'].number > 1 else None
        return context


def add_contents_list(html):
    """Give h2/h3 headings an id and return (html, [(id, text, level)]) for a table of contents."""
    import re
    from django.utils.text import slugify
    toc, used = [], set()

    def repl(m):
        level, attrs, inner = m.group(1), m.group(2), m.group(3)
        text = strip_tags(inner).strip()
        if not text or 'id=' in attrs:
            return m.group(0)
        slug = base = slugify(text)[:60] or 'section'
        n = 2
        while slug in used:
            slug, n = f'{base}-{n}', n + 1
        used.add(slug)
        toc.append((slug, text, int(level)))
        return f'<h{level}{attrs} id="{slug}">{inner}</h{level}>'

    return re.sub(r'<h([23])([^>]*)>(.*?)</h\1>', repl, html or '', flags=re.S), toc


class BlogDetailView(DetailView):
    model = Blogs
    context_object_name = 'blog'
    template_name = 'Blogs/blog_detail.html'

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        blog = self.object

        # Recent posts (exclude current)
        context['recent_posts'] = Blogs.objects.exclude(
            id=blog.id
        ).only('id', 'title', 'image', 'published_date', 'slug')[:5]

        # Calculate reading time
        if blog.content:
            word_count = len(strip_tags(blog.content).split())
            context['reading_time'] = max(1, round(word_count / 200))
        else:
            context['reading_time'] = 1

        context['content_html'], toc = add_contents_list(blog.content)
        context['toc'] = toc if len(toc) >= 3 else []
        return context


class GalleryView(ListView):
    model = Gallery
    template_name = 'Home/gallery.html'
    context_object_name = 'galleries'

    def get_queryset(self):
        return Gallery.objects.select_related('category').only(
            'id', 'name', 'image', 'category__id', 'category__name'
        ).order_by('-id')[:300]

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)

        # Categories
        categories = GalleryCategory.objects.only('id', 'name').all()
        context['categories'] = categories

        # All galleries
        all_galleries = self.object_list
        context['all_galleries'] = list(all_galleries)[:24]      # the 'All' tab shows the newest 24; each category shows its own
        all_galleries = list(all_galleries)

        # Group galleries by category in Python (single query)
        galleries_by_category = {
            category.id: [g for g in all_galleries if g.category_id == category.id]
            for category in categories
        }
        context['galleries_by_category'] = galleries_by_category

        return context


class BrochureView(ListView):
    model = Brochure
    context_object_name = 'brochures'
    template_name = 'Home/brochures.html'

    def get_queryset(self):
        return Brochure.objects.only('id', 'title', 'pdf_file', 'image', 'description')


# Trekking Views
class TrekkingListView(ListView):
    """Generic list view for all trekking packages"""
    model = Trekking
    template_name = 'Trekking/trekking_list.html'
    context_object_name = 'packages'
    paginate_by = 12

    def get_queryset(self):
        return Trekking.objects.only(
            'id', 'name', 'image', 'price', 'days', 'category', 'location'
        ).all()

class KenyaTrekking(TemplateView):
    model = Trekking
    template_name = "Trekking/kenya.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["packages"] = Trekking.objects.filter(
            category="Kenya"
        ).only('id', 'name', 'image', 'price', 'days', 'category')[:12]
        return context


class TanzaniaTrekking(TemplateView):
    template_name = "Trekking/tanzania.html"


class KilimanjaroTrekking(ListView):
    model = Trekking
    template_name = "Trekking/kilimanjaro.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["packages"] = Trekking.objects.filter(
            category="Kilimanjaro"
        ).only('id', 'name', 'image', 'price', 'days', 'category')[:12]
        return context


class SuswaTrekking(TemplateView):
    model = Trekking
    template_name = "Trekking/suswa.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["packages"] = Trekking.objects.filter(
            category="Suswa"
        ).only('id', 'name', 'image', 'price', 'days', 'category')[:12]
        return context


class LongonotTrekking(TemplateView):
    model = Trekking
    template_name = "Trekking/longonot.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["packages"] = Trekking.objects.filter(
            category="Longonot"
        ).only('id', 'name', 'image', 'price', 'days', 'category')[:12]
        return context


class MeruTrekking(TemplateView):
    model = Trekking
    template_name = "Trekking/meru.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["packages"] = Trekking.objects.filter(
            category="Meru"
        ).only('id', 'name', 'image', 'price', 'days', 'category')[:12]
        return context


class TrekkingCategoryView(TrekkingListView):
    """View for specific trekking category"""
    template_name = 'Trekking/trekking_category.html'

    def get_queryset(self):
        category = self.kwargs.get('category')
        return super().get_queryset().filter(category=category)

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context['category'] = self.kwargs.get('category')
        return context


class TrekkingDetailView(AntiSpamViewMixin, DetailView):
    antispam_scope = 'trekking'
    model = Trekking
    context_object_name = "package"
    template_name = "Trekking/trekking_detail.html"

    def get_queryset(self):
        return Trekking.objects.only(
            'id', 'name', 'image', 'price', 'days', 'category',
            'location', 'description', 'persons'
        )

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        package = self.object

        # Itineraries
        context["itineraries"] = ItineraryTreking.objects.filter(
            package=package
        ).only('id', 'day_number', 'title', 'description', 'image').order_by('day_number')

        # Similar packages
        context['similar_packages'] = Trekking.objects.exclude(
            id=package.id
        ).filter(
            category=package.category
        ).only('id', 'name', 'image', 'price', 'days')[:3]

        # Form initialization
        initial_data = {}
        if self.request.user.is_authenticated:
            user = self.request.user
            initial_data = {
                'full_name': user.get_full_name() or user.username,
                'email': user.email,
            }
            if hasattr(user, 'phone'):
                initial_data['phone_number'] = user.phone

        if 'form' not in context:
            context['form'] = TrekkingBookingForm(initial=initial_data, package=package)
        return context

    def post(self, request, *args, **kwargs):
        self.object = package = self.get_object()
        form = TrekkingBookingForm(request.POST, package=package)
        if not form.is_valid():
            if form.spam_detected:
                return self.form_invalid(form)  # AntiSpamViewMixin: strike + 400
            return self.render_to_response(self.get_context_data(form=form))

        booking = form.save(commit=False)
        booking.booking_type = 'trekking'
        booking.trekking_package = package
        if request.user.is_authenticated:
            booking.client = request.user
        booking.save()

        handle_new_lead(booking, send_booking_confirmation)
        messages.success(request, _("Thank you %(name)s! Your trekking request for %(package)s "
                                    "has been received. We will contact you within 24 hours.")
                         % {'name': booking.name, 'package': package.name})
        return redirect(request.path)


# Simple Template Views
class AfricanWildLifeToursView(TemplateView):
    template_name = 'Services/african_wildlife_tours.html'


class TravelPartnershipsView(TemplateView):
    template_name = 'Services/travel_partnerships.html'


class HolidayTailorMadeToursView(TemplateView):
    template_name = 'Services/holiday_tailor_made_tours.html'


class AirportTransfersView(TemplateView):
    template_name = 'Services/airport_transfers.html'


class AirLineView(TemplateView):
    template_name = 'Home/airline.html'


# ---- Legal / support pages -------------------------------------------------
class LegalPageView(TemplateView):
    """Static legal pages (legal notice, privacy, terms, cookies)."""


class SitemapPageView(TemplateView):
    """Human-readable sitemap linking every public page."""
    template_name = 'Legal/sitemap.html'

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context['packages'] = AwesomePackages.objects.exclude(slug__isnull=True).exclude(slug='').only('name', 'slug', 'category').order_by('category', 'name')
        context['destinations'] = Destinations.objects.only('id', 'name').order_by('name')
        context['trekking'] = Trekking.objects.only('id', 'name').order_by('name')
        context['blogs'] = Blogs.objects.exclude(slug__isnull=True).exclude(slug='').only('title', 'slug').order_by('-published_date')[:30]
        from Hotels.models import Hotel
        context['hotels'] = Hotel.objects.filter(is_published=True).only('name', 'slug', 'location')
        return context


class ServiceDetailView(DetailView):
    """One service on its own page: what it is, how to enquire, and the other services."""
    model = Services
    context_object_name = 'service'
    template_name = 'Services/service_detail.html'

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context['other_services'] = Services.objects.exclude(pk=self.object.pk).only('id', 'name', 'icon')[:8]
        return context
