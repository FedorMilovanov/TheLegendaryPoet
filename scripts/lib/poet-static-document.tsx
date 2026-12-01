import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Poet } from '../../src/types/poet';
import type { MemoryPlace } from '../../src/data/memory-places';
import { approvedPoemHref, type PoemPageIndex } from '../../src/data/runtime/poemPagePayload';

const emptyRoot = '<div id="root"></div>';

function paragraphs(value: string, className: string, dataAttribute?: string): ReactNode[] {
  return value.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean).map((part, index) =>
    createElement('p', {
      key: index,
      className,
      ...(dataAttribute ? { [dataAttribute]: '' } : {}),
    }, part),
  );
}

function renderPhoto(photo: MemoryPlace['photos'][number]) {
  return createElement('figure', {
    key: photo.src,
    'data-memory-photo': photo.src,
    'data-memory-photo-credit': photo.credit,
    'data-memory-photo-source': photo.source,
    'data-memory-photo-source-label': photo.sourceLabel,
    'data-memory-photo-license': photo.license,
    'data-memory-photo-license-url': photo.licenseUrl,
    className: 'theme-elevated-surface overflow-hidden rounded-xl border',
  },
    createElement('img', {
      src: photo.src,
      alt: photo.alt,
      width: photo.width,
      height: photo.height,
      loading: 'lazy',
      decoding: 'async',
      className: 'block h-auto w-full',
    }),
    createElement('figcaption', {
      'data-memory-photo-caption': '',
      className: 'theme-text px-4 pt-3 text-sm leading-relaxed',
    }, photo.caption),
    createElement('p', { className: 'theme-functional-muted px-4 pt-2 text-xs leading-relaxed' },
      'Фото: ', photo.credit, ' · ', photo.sourceLabel,
    ),
    createElement('p', { className: 'theme-functional-muted px-4 pb-4 pt-1 text-xs leading-relaxed' },
      createElement('a', {
        href: photo.source,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'underline underline-offset-2',
      }, 'Источник'),
      ' · ',
      createElement('a', {
        href: photo.licenseUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'underline underline-offset-2',
      }, photo.license),
    ),
  );
}

function renderMemoryPlace(place: MemoryPlace) {
  return createElement('article', {
    key: place.id,
    'data-memory-place': place.id,
    className: 'theme-elevated-surface space-y-5 rounded-2xl border p-4 sm:p-6',
  },
    createElement('header', { className: 'space-y-2' },
      createElement('h3', {
        'data-memory-place-title': '',
        className: 'theme-text font-serif text-2xl',
      }, place.title),
      createElement('p', { className: 'theme-functional-muted text-sm' }, place.location, ' · ', place.date),
      createElement('p', {
        'data-memory-place-intro': '',
        className: 'theme-text leading-relaxed',
      }, place.intro),
    ),
    place.facts.length ? createElement('dl', { className: 'grid gap-3 sm:grid-cols-3' },
      place.facts.map(fact => createElement('div', { key: fact.label, className: 'theme-page-surface rounded-lg p-3' },
        createElement('dt', { className: 'theme-functional-muted text-xs' }, fact.label),
        createElement('dd', { className: 'theme-text mt-1 font-semibold' }, fact.value),
      )),
    ) : null,
    place.timeline.length ? createElement('ol', { className: 'space-y-3 border-l pl-4' },
      place.timeline.map(event => createElement('li', { key: event.date, className: 'theme-text leading-relaxed' },
        createElement('strong', { className: 'mr-2' }, event.date),
        event.text,
      )),
    ) : null,
    place.detailNote ? createElement('aside', { className: 'theme-page-surface rounded-lg p-4' },
      createElement('h4', { className: 'theme-text font-semibold' }, place.detailNote.title),
      createElement('p', { className: 'theme-text mt-2 text-sm leading-relaxed' }, place.detailNote.text),
    ) : null,
    place.literaryConnection ? createElement('p', { className: 'theme-functional-muted text-sm leading-relaxed' },
      'Литературная связь: ',
      createElement('a', {
        href: place.literaryConnection.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'underline underline-offset-2',
      }, place.literaryConnection.attribution),
    ) : null,
    createElement('div', {
      'data-memory-place-photos': '',
      className: 'grid gap-4 sm:grid-cols-2',
    }, place.photos.map(renderPhoto)),
    place.sources.length ? createElement('ul', { className: 'space-y-1 text-sm' },
      place.sources.map(source => createElement('li', { key: source.url },
        createElement('a', {
          href: source.url,
          target: '_blank',
          rel: 'noopener noreferrer',
          className: 'theme-functional-muted underline underline-offset-2',
        }, source.label),
      )),
    ) : null,
  );
}

/**
 * Rights-safe first-response author document. It exposes canonical biography,
 * work titles and the Memory Places SSOT, but never copies poem bodies into the
 * static author response. Only approved standalone poem routes become links.
 */
export function renderAuthorStaticBody(
  document: string,
  poet: Poet,
  memoryPlaces: readonly MemoryPlace[],
  index: PoemPageIndex,
): string {
  if (document.split(emptyRoot).length !== 2) {
    throw new Error('Author prerender requires exactly one empty application root');
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(poet.id)) {
    throw new Error('Author prerender received an invalid canonical id');
  }
  if (!poet.shortBio.trim() || !poet.fullBio.trim()) {
    throw new Error('Author prerender requires canonical short and full biographies');
  }
  if (!memoryPlaces.length || memoryPlaces.some(place => place.poetId !== poet.id || !place.photos.length)) {
    throw new Error('Author prerender requires the canonical Memory Places exhibit and photos');
  }
  const photos = memoryPlaces.flatMap(place => place.photos);
  if (new Set(photos.map(photo => photo.src)).size !== photos.length) {
    throw new Error('Author prerender contains duplicate original Memory Places image sources');
  }

  const routePath = '/poets/' + poet.id;
  const entries = poet.poems.map(poem => ({
    poem,
    href: approvedPoemHref(index, poet.id, poem.id),
  }));
  const body = renderToStaticMarkup(createElement('main', {
    id: 'main-content',
    'data-poet-static-path': routePath,
    'data-poet-static-id': poet.id,
    'data-poet-static-version': '1',
    className: 'theme-page-surface mx-auto max-w-6xl space-y-10 px-4 pb-32 pt-24 sm:px-8',
  },
    createElement('nav', { 'aria-label': 'Хлебные крошки', className: 'theme-functional-muted text-sm' },
      createElement('a', { href: '/', className: 'underline underline-offset-2' }, 'Главная'),
      ' / ',
      createElement('a', { href: '/poets', className: 'underline underline-offset-2' }, 'Поэты'),
      ' / ',
      createElement('span', { 'aria-current': 'page' }, poet.name),
    ),
    createElement('header', { className: 'grid items-center gap-6 md:grid-cols-[12rem_minmax(0,1fr)]' },
      createElement('img', {
        src: poet.photo,
        alt: 'Портрет: ' + (poet.fullName || poet.name),
        width: 320,
        height: 420,
        loading: 'eager',
        decoding: 'async',
        fetchPriority: 'high',
        'data-poet-photo': '',
        className: 'mx-auto max-h-80 w-full max-w-64 rounded-xl object-cover',
      }),
      createElement('div', { className: 'space-y-4' },
        createElement('p', { className: 'theme-functional-muted text-sm' },
          poet.birthYear, '–', poet.deathYear ?? 'н. в.',
          poet.nationality ? ' · ' + poet.nationality : '',
        ),
        createElement('h1', { className: 'theme-text font-serif text-4xl sm:text-5xl' }, poet.name),
        createElement('p', {
          'data-poet-short-bio': '',
          className: 'theme-text max-w-3xl text-lg leading-relaxed',
        }, poet.shortBio),
      ),
    ),
    createElement('section', {
      'data-poet-biography': '',
      'aria-labelledby': 'poet-biography-title',
      className: 'space-y-4',
    },
      createElement('h2', { id: 'poet-biography-title', className: 'theme-text font-serif text-2xl' }, 'Биография'),
      ...paragraphs(poet.fullBio, 'theme-text leading-relaxed', 'data-poet-full-bio'),
    ),
    poet.famousWorks.length ? createElement('section', {
      'aria-labelledby': 'poet-famous-works-title',
      className: 'space-y-3',
    },
      createElement('h2', { id: 'poet-famous-works-title', className: 'theme-text font-serif text-2xl' }, 'Известные произведения'),
      createElement('ul', { className: 'grid gap-2 sm:grid-cols-2' },
        poet.famousWorks.map(work => createElement('li', {
          key: work,
          'data-poet-famous-work': '',
          className: 'theme-elevated-surface rounded-lg border p-3',
        }, work)),
      ),
    ) : null,
    createElement('section', {
      'data-poet-poems': '',
      'aria-labelledby': 'poet-poems-title',
      className: 'space-y-4',
    },
      createElement('header', { className: 'space-y-2' },
        createElement('h2', { id: 'poet-poems-title', className: 'theme-text font-serif text-2xl' }, 'Стихотворения'),
        createElement('p', { className: 'theme-functional-muted text-sm' },
          'В этом разделе приведены названия произведений. Полный текст публикуется только на отдельно проверенных страницах.',
        ),
      ),
      createElement('ol', { className: 'grid gap-3 sm:grid-cols-2' },
        entries.map(({ poem, href }) => createElement('li', {
          key: poem.id,
          id: 'poem-' + poem.id,
          'data-poet-poem-id': poem.id,
          'data-poet-poem-title': poem.title,
          className: 'theme-elevated-surface rounded-lg border p-4',
        },
          createElement('h3', { className: 'theme-text font-semibold break-words' }, poem.title),
          poem.yearLabel || poem.year ? createElement('p', { className: 'theme-functional-muted mt-1 text-xs' }, poem.yearLabel || String(poem.year)) : null,
          href ? createElement('a', {
            href,
            'aria-label': 'Читать отдельно: ' + poem.title,
            className: 'theme-text mt-2 inline-flex min-h-11 items-center underline underline-offset-4',
          }, 'Читать отдельно') : null,
        )),
      ),
    ),
    createElement('section', {
      'data-poet-memory-places': '',
      'aria-labelledby': 'poet-memory-places-title',
      className: 'space-y-5',
    },
      createElement('header', { className: 'space-y-2' },
        createElement('h2', { id: 'poet-memory-places-title', className: 'theme-text font-serif text-2xl' }, 'Места памяти'),
        createElement('p', { className: 'theme-functional-muted text-sm' },
          'Мемориальные места, документальные фотографии и источники сведений.',
        ),
      ),
      memoryPlaces.map(renderMemoryPlace),
    ),
    poet.sources?.length ? createElement('section', {
      'data-poet-sources': '',
      'aria-labelledby': 'poet-sources-title',
      className: 'space-y-3',
    },
      createElement('h2', { id: 'poet-sources-title', className: 'theme-text font-serif text-2xl' }, 'Биографические источники'),
      createElement('ul', { className: 'space-y-2' },
        poet.sources.map(source => createElement('li', { key: source.url },
          createElement('a', {
            href: source.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'theme-functional-muted underline underline-offset-2',
          }, source.title),
        )),
      ),
    ) : null,
  ));
  return document.replace(emptyRoot, () => '<div id="root">' + body + '</div>');
}
