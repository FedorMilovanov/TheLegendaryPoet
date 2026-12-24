import type { Essay, EssaySource } from '../../types/essay';
import { fetNewYearEssay } from './fetNewYearEssay';
import { fetSiyalaNochEssay } from './fetSiyalaNochEssay';
import { yeseninKutezhiVisual } from './yeseninVisual';
import { yeseninArchiveSources } from './yeseninArchiveSources';
import { yeseninDuncanFirstMeetingPublished } from './yeseninDuncanFirstMeetingPublished';
import { yeseninPartOnePublic } from './yeseninPartOnePublic';
import { yeseninPartTwoPublic } from './yeseninPartTwoPublic';
import {
  expandYeseninPartTwoBlocks,
  yeseninPartTwoExpansionSources,
} from './yeseninPartTwoExpansion';
import {
  supplementYeseninPartTwoBlocks,
  yeseninPartTwoSupplementSources,
} from './yeseninPartTwoSupplement';
import { mayakovskyPartOne } from './mayakovskyPartOne';
import { mayakovskyPartTwo } from './mayakovskyPartTwoVisual';
import { brikCaseVisual } from './brikCaseVisual';
import { lermontovRoadEssay } from './lermontovRoadEssay';
import { prorokDraft } from './prorokDraft';
import {
  brikDocumentSources,
  mayakovskyEarlySources,
  mayakovskyLateSources,
} from './mayakovskySources';
import {
  brikSupplementalSources,
  mayakovskyEarlySupplementalSources,
} from './mayakovskySupplementalSources';
import {
  attachEssayCitations,
  brikCitationRules,
  mayakovskyPartOneCitationRules,
  mayakovskyPartTwoCitationRules,
} from './essayCitations';
import {
  brikEssayPlacements,
  mayakovskyPartOnePlacements,
  mayakovskyPartTwoPlacements,
  placeEssayImages,
} from './essayVisualLayout';
import { publishEssay, publishEssayCatalog } from './publishEssay';
import { simonovSonArtilleristaPublished } from './simonovSonArtilleristaPublished';
import { benislavskayaPublished } from './benislavskayaPublished';

// Build-time citation validation uses this canonical catalog boundary.
export {
  attachEssayCitations,
  sameCitationSources,
  mayakovskyPartOneCitationRules,
  mayakovskyPartTwoCitationRules,
  brikCitationRules,
} from './essayCitations';

function uniqueSources(sources: readonly EssaySource[] = []): EssaySource[] {
  const seen = new Set<string>();
  return sources.filter((source) => {
    const secureUrl = source.url?.startsWith('http:')
      ? `https:${source.url.slice(5)}`
      : source.url;
    const key = secureUrl?.endsWith('/')
      ? secureUrl.slice(0, -1)
      : secureUrl ?? `${source.id ?? ''}:${source.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const lermontovRoadPublished = publishEssay(lermontovRoadEssay, {
  dateModified: '2026-08-04',
  cover: '/images/essays/lermontov/lermontov-road-hero.webp',
  cardCover: '/images/essays/lermontov/lermontov-road-hero.webp',
  coverAlt:
    'Михаил Лермонтов на одинокой ночной дороге — редакционная кинематографическая реконструкция образного мира стихотворения',
  coverKind: 'reconstruction',
  coverCredit:
    'THE LEGENDARY POET · редакционная реконструкция на основе портретного референса',
});

const prorokPublished = publishEssay(prorokDraft);

const yeseninKutezhiPublished = publishEssay(yeseninKutezhiVisual, {
  coverKind: 'reconstruction',
  coverCredit: 'THE LEGENDARY POET · редакционная реконструкция',
  sources: uniqueSources([
    ...(yeseninKutezhiVisual.sources ?? []),
    ...yeseninArchiveSources,
  ]),
});

const yeseninPartOnePublished = publishEssay(yeseninPartOnePublic, {
  dateModified: '2026-10-15',
});

const yeseninDuncanPublished = publishEssay(yeseninDuncanFirstMeetingPublished, {
  dateModified: '2026-08-05',
});

const yeseninPartTwoLedgerUrl =
  'https://github.com/FedorMilovanov/TheLegendaryPoet/blob/main/docs/research/YESENIN_PART_II_PUBLICATION_SOURCE_LEDGER_2026-08.md';

const yeseninPartTwoOfficialUrls: Record<string, string> = {
  'yes2-letopis-t3-k1':
    'https://biblio.imli.ru/index.php/ruslit/527-esenin-s-a/823-letopis-zhizni-i-tvorchestva-s-a-esenina-tom-3',
  'yes2-letopis-t3-k2':
    'https://biblio.imli.ru/index.php/ruslit/527-esenin-s-a/824-letopis-zhizni-i-tvorchestva-s-a-esenina-tom-3-kniga-2',
  'yes2-letopis-t5-k1':
    'https://biblio.imli.ru/index.php/component/abook/book/826-letopis-zhizni-i-tvorchestva-s-a-esenina-tom-5?Itemid=0&catid=527%3Aesenin-s-a',
  'yes2-duncan-russian-days-1929-tu':
    'https://dl.tufts.edu/concern/pdfs/h415pp46s',
};

const yeseninPartTwoSourceOverrides: Record<string, Partial<EssaySource>> = {
  'yes2-lab-letter-1992': {
    title: 'ПСС, т. 4: опубликованный академический witness заключения № 2028 от 15 июня 1992 года',
    url: 'https://feb-web.ru/feb/esenin/texts/e74/e74-323-.htm?cmd=p',
    institution: 'ФЭБ / ИМЛИ РАН',
    note: 'Публичный академический комментарий передаёт вывод лабораторного заключения № 2028 о крови как пишущем веществе. Эта ссылка не выдаётся за оригинальный лабораторный документ и не устанавливает адресата, мотив или юридическую функцию стихотворения.',
  },
  'yes2-commission-1991-1993': {
    title: 'Ю. Л. Прокушев. «Прозрения гения»: публичный академический witness итогов комиссии 1991–1993 годов',
    url: 'https://feb-web.ru/feb/esenin/chronics/el1/el1-005-.htm?cmd=p',
    institution: 'ФЭБ / ИМЛИ РАН',
    year: 2003,
    note: 'Публичная академическая публикация цитирует и описывает выводы комиссии и проведённых экспертиз. Это не ссылка на полный архив комиссии и не утверждение, что первоначальная процедура была безупречной.',
  },
  'yes2-power-attorney-1925-12-27': {
    title: 'ПСС, т. 7, кн. 2: доверенность В. И. Эрлиху от 27 декабря 1925 года',
    url: 'https://feb-web.ru/feb/esenin/texts/e72/e72-266-.htm?cmd=p',
    institution: 'ФЭБ / ИМЛИ РАН',
    note: 'ПСС печатает документ № 53 по подлиннику ИМЛИ, ф. 32, оп. 2, ед. хр. 38: текст написан В. И. Эрлихом, подпись и дата — рукой Есенина, заверение — М. А. Фромана. Публичная FEB-страница является академической публикацией документа, а не разрешением воспроизводить архивное факсимиле.',
  },
  'yes2-pss-letters-comments': {
    title: 'ПСС, т. 6: письма и академические комментарии',
    url: 'https://feb-web.ru/feb/esenin/texts/es6/es6-233-.htm?cmd=p',
    institution: 'ФЭБ / ИМЛИ РАН',
    year: 1999,
    note: 'Публичный том ПСС содержит письма и академические комментарии, включая письмо № 106 А. М. Сахарову (апрель 1921 года) и разбор издательского замысла «Ржаных коней». В раннем абзаце 1921 года источник используется для документированной издательской части; хронологический каркас остаётся за Летописью.',
  },
  'yes2-gilyarevsky-act-1925-12-29': {
    title: 'Акт вскрытия трупа С. Есенина',
    url: 'https://or.imli.ru/akt-vskrytiya-trupa-s-esenina',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 47',
    note: 'Публичная архивная карточка ИМЛИ идентифицирует точный объект акта вскрытия. Она используется как object-level provenance и не объявляет первоначальную процедуру безупречной; права на воспроизведение изображения документа отдельно не предоставляются.',
  },
};

const yeseninPartTwoGrzhebinCoverSource: EssaySource = {
  id: 'yesenin-grzhebin-1922-cover',
  title: 'С. А. Есенин. «Собрание стихов и поэм», т. I. Берлин, 1922 — обложка',
  url: 'https://catalog.shm.ru/entity/OBJECT/133719',
  kind: 'archive',
  institution: 'Государственный исторический музей · object 133719',
  year: 1922,
  note: 'Точный музейный экземпляр. Публичная delivery-копия Wikimedia Commons загружена непосредственно из этой карточки ГИМ и помечена Public Domain / free of known restrictions.',
};

const yeseninPartTwoP75Sources: EssaySource[] = [
  {
    id: 'yes2-pss-do-svidanya-commentary',
    title: 'ПСС, т. 4: комментарий к «До свиданья, друг мой, до свиданья…»',
    url: 'https://feb-web.ru/feb/esenin/texts/e74/e74-323-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / ИМЛИ РАН',
    year: 1996,
    note: 'Item-level академический комментарий к последнему стихотворению: первые публикации, автограф, экспертизы и границы гипотез об адресате. Не превращает стихотворение в юридически доказанную предсмертную записку.',
  },
  {
    id: 'yes2-anna-snegina-commentary',
    title: 'ПСС, т. 3: текстология и публикационная история «Анны Снегиной»',
    url: 'https://feb-web.ru/feb/esenin/texts/es3/es3-435-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / ИМЛИ РАН',
    year: 1998,
    note: 'Академический комментарий фиксирует рукописную работу, наборный экземпляр и несколько прижизненных публикаций «Анны Снегиной». Используется только для её собственной текстовой и публикационной истории.',
  },
  {
    id: 'yes2-late-winter-poetry-commentary',
    title: 'ПСС, т. 4: комментарии к поздней зимней лирике 1925 года',
    url: 'https://feb-web.ru/feb/esenin/texts/e74/e74-323-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / ИМЛИ РАН',
    year: 1996,
    note: 'Академический комментарий к стихотворениям конца 1925 года фиксирует рукописную provenance, датировки и первые, в том числе посмертные, публикации. Не используется как медицинское свидетельство.',
  },
  {
    id: 'yes2-nasedkin-posledniy-god',
    title: 'В. Ф. Наседкин. «Последний год Есенина»',
    url: 'https://feb-web.ru/feb/esenin/critics/ev2/ev2-303-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / «С. А. Есенин в воспоминаниях современников», т. 2',
    year: 1986,
    note: 'Item-level мемуарное свидетельство о посещении Есенина в клинике 20 декабря 1925 года. Используется для самого визита и содержания воспоминания; не заменяет Летопись как хронологическую authority и не является медицинским диагнозом.',
  },
  {
    id: 'yes2-ivnev-o-sergee-esenine',
    title: 'Рюрик Ивнев. «О Сергее Есенине»',
    url: 'https://feb-web.ru/feb/esenin/critics/ev1/ev1-324-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / «С. А. Есенин в воспоминаниях современников», т. 1',
    year: 1986,
    note: 'Item-level мемуар Рюрика Ивнева, участника имажинистского круга. Используется для последующей жизни литературной среды после публичного разрыва; датированные заявления о роспуске группы остаются за документами ПСС.',
  },
];

const yeseninPartTwoMemoirSources: EssaySource[] = [
  {
    id: 'yes2-benislavskaya-memoir',
    title: 'Г. А. Бениславская. «Воспоминания о Есенине»',
    url: 'https://feb-web.ru/feb/esenin/critics/ev2/ev2-049-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / «С. А. Есенин в воспоминаниях современников», т. 2',
    year: 1986,
    note: 'Item-level мемуар близкого человека. Используется для документирования личной цены поздней неустроенности; субъективность мемуара не скрывается и проверяется по редакционному комментарию и датированным документам.',
  },
  {
    id: 'yes2-memoirs-editorial-comments-vol2',
    title: 'А. А. Козловский. Комментарии к т. 2 «С. А. Есенин в воспоминаниях современников»',
    url: 'https://feb-web.ru/feb/esenin/critics/ev2/ev2-361-.htm?cmd=p',
    kind: 'research',
    institution: 'ФЭБ / Художественная литература',
    year: 1986,
    note: 'Редакционно-текстологический контроль мемуарного корпуса: происхождение рукописей, незавершённость, субъективность и расхождения с хронологией не сглаживаются.',
  },
];

const yeseninPartTwoDecemberInquirySources: EssaySource[] = [
  {
    id: 'yes2-inquiry-nazaryev-1925-12-28',
    title: 'Протокол опроса В. М. Назарьева',
    url: 'https://or.imli.ru/protokol-oprosa-v-m-nazareva',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 40',
    year: 1925,
    note: 'Exact object page протокола управляющего гостиницей. Используется для следственного свидетельства о гостиничном слое; не заменяет отсутствующую гостиничную книгу или карточку номера и не даёт разрешения на републикацию архивного изображения.',
  },
  {
    id: 'yes2-inquiry-ea-ustinova-1925-12-28',
    title: 'Протокол опроса Е. А. Устиновой',
    url: 'https://or.imli.ru/protokol-oprosa-e-a-ustinovoj',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 42',
    year: 1925,
    note: 'Exact object page современного событию протокола Е. А. Устиновой. Протокол отделяется от позднейших мемуарных редакций; архивная карточка не является лицензией на воспроизведение листа.',
  },
  {
    id: 'yes2-inquiry-ehrlich-1925-12-28',
    title: 'Протокол опроса В. И. Эрлиха',
    url: 'https://or.imli.ru/protokol-oprosa-v-i-erlikha',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 43',
    year: 1925,
    note: 'Exact object page современного событию протокола В. И. Эрлиха. Используется для свидетельства о передаче последнего стихотворения; не сливается с поздней переработкой воспоминаний и не устанавливает юридический статус текста.',
  },
];

const yeseninPartTwoDeathObjectSources: EssaySource[] = [
  {
    id: 'yes2-death-discovery-act-1925-12-28',
    title: 'Акт об обнаружении тела С. Есенина',
    url: 'https://or.imli.ru/akt-ob-obnaruzhenii-tela-s-esenina',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 39',
    year: 1925,
    note: 'Exact object page акта обнаружения. Подтверждает существование и архивный шифр документа; карточка каталога не выдаётся за просмотр всего оригинального дела и не даёт право на републикацию изображения.',
  },
  {
    id: 'yes2-inquiry-gf-ustinov-1925-12-28',
    title: 'Протокол опроса Г. Ф. Устинова',
    url: 'https://or.imli.ru/protokol-oprosa-g-f-ustinova',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 41',
    year: 1925,
    note: 'Exact object page современного событию протокола Г. Ф. Устинова. Используется как отдельная архивная единица, а не как замена позднейшим мемуарам.',
  },
  {
    id: 'yes2-death-inventory-1925-12-28',
    title: 'Протокол описи вещей в номере Есенина',
    url: 'https://or.imli.ru/protokol-opisi-veshchej-v-nomere-esenina',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 44',
    year: 1925,
    note: 'Exact object page описи имущества в гостиничном номере. Карточка подтверждает объект и шифр; содержание не расширяется деталями, не прочитанными в публичном представлении.',
  },
  {
    id: 'yes2-death-phoneogram-1925-12-28',
    title: 'Телефонограмма о доставке тела С. Есенина в Обуховскую больницу',
    url: 'https://or.imli.ru/telefonogramma-o-dostavke-trupa-s-esenina-v-obukhovskuyu-bolnitsu',
    kind: 'primary',
    institution: 'Отдел рукописей ИМЛИ РАН · ф. 32, оп. 2, ед. 45',
    year: 1925,
    note: 'Exact object page телефонограммы. Используется только как provenance конкретного документа и звена официального документооборота после обнаружения тела.',
  },
];

const yeseninPartTwoChaginCommonsUrl =
  'https://commons.wikimedia.org/wiki/File:Chagin_and_Esenin_1924.jpg';
const yeseninPartTwoGrzhebinCommonsUrl =
  'https://commons.wikimedia.org/wiki/File:Есенин_С.А._Собрание_стихов_и_поэм._Т._I._1922г_(обложка_изд._Гржебина_З.)_ГИМ.jpg';
const yeseninPartTwoGrzhebinImageUrl =
  'https://upload.wikimedia.org/wikipedia/commons/9/92/%D0%95%D1%81%D0%B5%D0%BD%D0%B8%D0%BD_%D0%A1.%D0%90._%D0%A1%D0%BE%D0%B1%D1%80%D0%B0%D0%BD%D0%B8%D0%B5_%D1%81%D1%82%D0%B8%D1%85%D0%BE%D0%B2_%D0%B8_%D0%BF%D0%BE%D1%8D%D0%BC._%D0%A2._I._1922%D0%B3_%28%D0%BE%D0%B1%D0%BB%D0%BE%D0%B6%D0%BA%D0%B0_%D0%B8%D0%B7%D0%B4._%D0%93%D1%80%D0%B6%D0%B5%D0%B1%D0%B8%D0%BD%D0%B0_%D0%97.%29_%D0%93%D0%98%D0%9C.jpg';

const yeseninPartTwoPublished = publishEssay(yeseninPartTwoPublic, {
  dateModified: '2026-10-24',
  cover: '/images/essays/yesenin/yesenin-part-2-editorial.webp',
  cardCover: '/images/essays/yesenin/yesenin-part-2-editorial.webp',
  coverAlt: 'Сергей Есенин за письменным столом — редакционная кинематографическая реконструкция зрелого периода 1921–1925 годов',
  coverKind: 'reconstruction',
  coverCredit: 'THE LEGENDARY POET · редакционная реконструкция на основе архивных портретных референсов',
  sources: [
    ...(yeseninPartTwoPublic.sources ?? [])
      .filter(
        (source) =>
          source.id !== 'yesenin-chagin-1924' &&
          source.id !== 'yes2-inquiry-protocols-1925-12-28' &&
          source.id !== 'yes2-pss-poetry-comments' &&
          source.id !== 'yes2-contemporary-memoirs-1986' &&
          source.id !== 'yes2-imli-death-documents-2003',
      )
      .map((source) => {
        const officialUrl = source.id ? yeseninPartTwoOfficialUrls[source.id] : undefined;
        const sourceOverride = source.id ? yeseninPartTwoSourceOverrides[source.id] : undefined;
        const url = sourceOverride?.url ?? officialUrl ?? source.url;
        return { ...source, ...sourceOverride, url };
      }),
    yeseninPartTwoGrzhebinCoverSource,
    ...yeseninPartTwoP75Sources,
    ...yeseninPartTwoMemoirSources,
    ...yeseninPartTwoDecemberInquirySources,
    ...yeseninPartTwoDeathObjectSources,
    ...yeseninPartTwoExpansionSources,
    ...yeseninPartTwoSupplementSources,
    {
      id: 'yes2-publication-ledger',
      title: 'Как проверялись источники этой части: публичный реестр публикации',
      url: yeseninPartTwoLedgerUrl,
      kind: 'context',
      institution: 'THE LEGENDARY POET',
      note: 'Редакционный реестр: какое печатное издание и какая страница стоят за каждым документом, включая архивные дела без публичного адреса.',
    },
  ],
  blocks: supplementYeseninPartTwoBlocks(expandYeseninPartTwoBlocks(yeseninPartTwoPublic.blocks.map((block) => {
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('В эти годы рядом существовали вещи')
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-memoirs-editorial-comments-vol2',
          'yes2-pss-business-documents',
          'yes2-pss-legal-1923',
          'yes2-death-discovery-act-1925-12-28',
          'yes2-publication-ledger',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Разница языков осложняла общение')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-duncan-russian-days-1929-tu'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Эта короткая газетная дуэль хорошо показывает')
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-pss-declarations-vol7k1',
          'yes2-byt-i-iskusstvo-1921',
          'yes2-ivnev-o-sergee-esenine',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Поздняя поэзия Есенина в 1925 году не складывается')
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-letopis-t5-k1',
          'yes2-anna-snegina-commentary',
          'yes2-persian-motifs-commentary',
          'yes2-black-man-commentary',
          'yes2-late-winter-poetry-commentary',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('26 ноября Есенин был помещён в клинику 1-го МГУ')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-letopis-t5-k1', 'yes2-medical-facsimile-1925'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('20 декабря Василий Наседкин и Екатерина Есенина посетили поэта')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-letopis-t5-k1', 'yes2-nasedkin-posledniy-god'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Пребывание в «Англетере»')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-pss-do-svidanya-commentary', 'yes2-inquiry-nazaryev-1925-12-28'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('27 декабря была оформлена доверенность Вольфу Эрлиху')
    ) {
      return {
        ...block,
        text: '27 декабря была оформлена доверенность Вольфу Эрлиху. Академическая публикация ПСС печатает документ по подлиннику ИМЛИ, ф. 32, оп. 2, ед. хр. 38, и отдельно указывает распределение почерков: текст написал Эрлих, подпись и дату поставил Есенин, удостоверительную запись сделал М. А. Фроман. Это конкретное практическое поручение. Оно не опровергает кризис, но не позволяет описывать последний день как время, из которого полностью исчезло будущее.',
        sourceIds: ['yes2-power-attorney-1925-12-27'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Тем же утром Есенин передал Эрлиху')
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-lab-letter-1992',
          'yes2-inquiry-ehrlich-1925-12-28',
          'yes2-inquiry-ea-ustinova-1925-12-28',
        ],
      };
    }
    if (
      block.type === 'note' &&
      block.variant === 'myth' &&
      block.claim === 'Последнее стихотворение — юридически доказанная предсмертная записка Эрлиху.'
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-lab-letter-1992',
          'yes2-inquiry-ehrlich-1925-12-28',
          'yes2-inquiry-ea-ustinova-1925-12-28',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('В ночь с 27 на 28 декабря Есенин умер')
    ) {
      return {
        ...block,
        text: 'В ночь с 27 на 28 декабря Есенин умер. Современное событию расследование и судебно-медицинский акт Александра Гиляревского квалифицировали смерть как самоубийство через повешение. В открытом каталоге Отдела рукописей ИМЛИ независимо проверяются точные архивные единицы: акт обнаружения тела, протоколы управляющего и свидетелей, опись вещей в номере, телефонограмма о доставке тела в Обуховскую больницу и акт вскрытия. Эти карточки подтверждают существование и архивные шифры документов, но не дают права считать просмотренной каждую страницу оригинального дела и не превращают каталог в полную реконструкцию порядка листов. Поэтому утверждение «официальная версия не имела документов» неверно.',
        sourceIds: [
          'yes2-death-discovery-act-1925-12-28',
          'yes2-inquiry-nazaryev-1925-12-28',
          'yes2-inquiry-gf-ustinov-1925-12-28',
          'yes2-inquiry-ea-ustinova-1925-12-28',
          'yes2-inquiry-ehrlich-1925-12-28',
          'yes2-death-inventory-1925-12-28',
          'yes2-death-phoneogram-1925-12-28',
          'yes2-gilyarevsky-act-1925-12-29',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Процедура оставляет вопросы о полноте осмотра')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-commission-1991-1993', 'yes2-gilyarevsky-act-1925-12-29'],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Разрушение не является доказательством избранности')
    ) {
      return {
        ...block,
        sourceIds: [
          'yes2-benislavskaya-memoir',
          'yes2-memoirs-editorial-comments-vol2',
          'yes2-letopis-t5-k1',
        ],
      };
    }
    if (
      block.type === 'paragraph' &&
      block.text.startsWith('Последнее стихотворение остаётся стихотворением')
    ) {
      return {
        ...block,
        sourceIds: ['yes2-lab-letter-1992', 'yes2-pss-do-svidanya-commentary'],
      };
    }
    if (block.type === 'image' && block.sourceUrl === yeseninPartTwoChaginCommonsUrl) {
      return {
        ...block,
        src: yeseninPartTwoGrzhebinImageUrl,
        alt: 'Обложка первого тома «Собрания стихов и поэм» Сергея Есенина, Берлин, 1922 год',
        caption: '«Собрание стихов и поэм», т. I. Берлин: издательство З. И. Гржебина, 1922.',
        credit: 'Государственный исторический музей · Wikimedia Commons · общественное достояние',
        sourceUrl: yeseninPartTwoGrzhebinCommonsUrl,
        objectPosition: '50% 50%',
      };
    }
    if (block.type !== 'image' || block.credit?.includes('общественное достояние')) return block;
    return {
      ...block,
      credit: `${block.credit ?? 'Wikimedia Commons'} · общественное достояние`,
    };
  }))),
});

const mayakovskyPartOnePublished = publishEssay(mayakovskyPartOne, {
  dateModified: '2026-08-04',
  cover: '/images/essays/mayakovsky/mayakovsky-part-1-hero.webp',
  cardCover: '/images/essays/mayakovsky/mayakovsky-part-1-hero.webp',
  coverAlt:
    'Молодой Владимир Маяковский читает стихи со сцены в жёлто-чёрной футуристической кофте — редакционная реконструкция',
  coverKind: 'reconstruction',
  coverCredit:
    'THE LEGENDARY POET · редакционная реконструкция на основе архивных портретных референсов',
  blocks: placeEssayImages(
    attachEssayCitations(mayakovskyPartOne.blocks, mayakovskyPartOneCitationRules),
    mayakovskyPartOnePlacements,
  ),
  sources: [...mayakovskyEarlySources, ...mayakovskyEarlySupplementalSources],
});

const mayakovskyPartTwoPublished = publishEssay(mayakovskyPartTwo, {
  dateModified: '2026-08-04',
  cover: '/images/essays/mayakovsky/mayakovsky-part-2-hero.webp',
  cardCover: '/images/essays/mayakovsky/mayakovsky-part-2-hero.webp',
  coverAlt:
    'Зрелый Владимир Маяковский в тёмном костюме на фоне города и конструктивистской графики — редакционная реконструкция позднего периода',
  coverKind: 'reconstruction',
  coverCredit:
    'THE LEGENDARY POET · редакционная реконструкция на основе архивных портретных референсов',
  blocks: placeEssayImages(
    attachEssayCitations(mayakovskyPartTwo.blocks, mayakovskyPartTwoCitationRules),
    mayakovskyPartTwoPlacements,
  ),
  sources: mayakovskyLateSources,
});

const brikCasePublished = publishEssay(brikCaseVisual, {
  dateModified: '2026-08-04',
  blocks: placeEssayImages(
    attachEssayCitations(brikCaseVisual.blocks, brikCitationRules),
    brikEssayPlacements,
  ),
  sources: [...brikDocumentSources, ...brikSupplementalSources],
});

export const essays: readonly Essay[] = publishEssayCatalog([
  publishEssay(fetNewYearEssay),
  publishEssay(fetSiyalaNochEssay),
  simonovSonArtilleristaPublished,
  benislavskayaPublished,
  lermontovRoadPublished,
  prorokPublished,
  yeseninKutezhiPublished,
  yeseninPartOnePublished,
  yeseninPartTwoPublished,
  yeseninDuncanPublished,
  mayakovskyPartOnePublished,
  mayakovskyPartTwoPublished,
  brikCasePublished,
]);

export function getAllEssays(): readonly Essay[] {
  return essays;
}

export function getEssayBySlug(slug: string): Essay | undefined {
  return essays.find((essay) => essay.slug === slug);
}
