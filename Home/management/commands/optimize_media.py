"""Shrink the big pictures in media/ without visible loss: longest side at most 2200 px, JPEG quality 82 (progressive),
PNG optimised losslessly. Originals are copied to a backup folder first. Same file names, so nothing in the database changes.

    python manage.py optimize_media                         # report only
    python manage.py optimize_media --apply                 # do it (originals saved under backups/media-originals-<date>/)
    python manage.py optimize_media --apply --max-side 1800 --quality 80
"""
import shutil
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 120_000_000
SKIP_DIRS = {'thumbs', 'CACHE', '__thumbs__'}


class Command(BaseCommand):
    help = 'Compress large JPEG/PNG uploads in place (dry run unless --apply)'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--max-side', type=int, default=2200)
        parser.add_argument('--quality', type=int, default=82)
        parser.add_argument('--min-kb', type=int, default=250, help='Ignore files smaller than this')

    def handle(self, *args, **o):
        root = Path(settings.MEDIA_ROOT)
        backup = Path(settings.BASE_DIR) / 'backups' / f'media-originals-{timezone.now():%Y%m%d-%H%M%S}'
        saved = total = changed = 0
        for path in sorted(root.rglob('*')):
            if not path.is_file() or SKIP_DIRS & set(path.relative_to(root).parts):
                continue
            ext = path.suffix.lower()
            if ext not in ('.jpg', '.jpeg', '.png') or path.stat().st_size < o['min_kb'] * 1024:
                continue
            before = path.stat().st_size
            total += before
            try:
                with Image.open(path) as im:
                    fmt, has_alpha = im.format, im.mode in ('RGBA', 'LA', 'P') and 'transparency' in im.info or im.mode in ('RGBA', 'LA')
                    im = ImageOps.exif_transpose(im)
                    if max(im.size) > o['max_side']:
                        im.thumbnail((o['max_side'], o['max_side']), Image.LANCZOS)
                    tmp = path.with_suffix(path.suffix + '.tmp')
                    if fmt == 'JPEG':
                        im.convert('RGB').save(tmp, 'JPEG', quality=o['quality'], optimize=True, progressive=True)
                    elif fmt == 'PNG':
                        im.save(tmp, 'PNG', optimize=True)
                    else:
                        continue
            except Exception as exc:
                self.stdout.write(f'  skip {path.relative_to(root)}: {exc}')
                continue
            after = tmp.stat().st_size
            if after > before * 0.9:                                      # not worth touching
                tmp.unlink()
                continue
            changed += 1
            saved += before - after
            self.stdout.write(f'  {path.relative_to(root)}: {before // 1024} KB -> {after // 1024} KB')
            if o['apply']:
                dest = backup / path.relative_to(root)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, dest)
                tmp.replace(path)
            else:
                tmp.unlink()
        mb = lambda n: f'{n / 1048576:.1f} MB'
        self.stdout.write(self.style.SUCCESS(f'{changed} pictures {"compressed" if o["apply"] else "would be compressed"}; '
                                             f'saves {mb(saved)} of {mb(total)} checked.'))
        if o['apply'] and changed:
            self.stdout.write(f'Originals kept in {backup}')
