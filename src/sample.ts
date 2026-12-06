import { newPerson, uid } from './model';
import type { Person, Relationship, SectionTemplate, Tree, Union } from './types';

/** Example tree shown on first run so the mockup has something to explore. */
export function sampleTree(): Tree {
  const X = 380;
  const Y = 250;
  const p = (x: number, y: number, f: Partial<Person>) => newPerson({ x: x * X, y: y * Y }, f);

  const edith = p(0, 0, {
    firstName: 'Edith', surname: 'Whitmore', maidenName: 'Hale', gender: 'female',
    birth: { year: 1883 }, death: { day: 14, month: 2, year: 1919 },
    jobs: [{ id: uid(), title: 'Seamstress', start: { year: 1898, estimated: true }, end: { year: 1904 } }],
    sections: [{ id: uid(), title: 'Marriage', text: "Married Arthur Whitmore at St Mary's Church in 1903." }],
    documents: [
      { id: uid(), name: 'Death certificate (original held by Aunt June)', date: { year: 1919 }, section: '', addedAt: new Date().toISOString() },
    ],
  });
  const dischargeId = uid();
  // A section template ("Military service") used by Arthur and George.
  const tf = { regiment: uid(), enlisted: uid(), papers: uid() };
  const militaryTemplate: SectionTemplate = {
    id: uid(), title: 'Military service', updatedAt: new Date().toISOString(),
    fields: [
      { id: tf.regiment, label: 'Regiment', type: 'text' },
      { id: tf.enlisted, label: 'Enlisted', type: 'date' },
      { id: tf.papers, label: 'Discharge papers', type: 'attachment' },
    ],
  };
  const arthur = p(1, 0, {
    firstName: 'Arthur', middleName: 'James', knownAs: 'Art', surname: 'Whitmore', gender: 'male',
    birth: { year: 1880, estimated: true }, death: { year: 1944 },
    jobs: [{ id: uid(), title: 'Coal miner', start: { year: 1895, estimated: true }, end: {} }],
    sections: [
      { id: uid(), title: 'Family stories', text: 'Remarried two years after Edith died in the influenza epidemic.' },
      {
        id: uid(), title: 'Military service', text: '', templateId: militaryTemplate.id,
        fields: [
          { id: uid(), label: 'Regiment', type: 'text', text: 'King\'s Own Yorkshire Light Infantry', templateFieldId: tf.regiment },
          { id: uid(), label: 'Enlisted', type: 'date', date: { year: 1915, estimated: true }, templateFieldId: tf.enlisted },
          { id: uid(), label: 'Discharge papers', type: 'attachment', docId: dischargeId, templateFieldId: tf.papers },
        ],
      },
    ],
    documents: [
      { id: dischargeId, name: 'Discharge papers (copy requested from archives)', date: { year: 1919 }, section: 'Military service', addedAt: new Date().toISOString() },
    ],
  });
  const florence = p(2, 0, {
    firstName: 'Florence', surname: 'Whitmore', maidenName: 'Bell', gender: 'female',
    birth: { year: 1890 }, death: { year: 1970 },
    jobs: [{ id: uid(), title: 'Housewife', start: {}, end: {} }],
  });
  const james = p(-1, 1, { firstName: 'James', surname: 'Carter', gender: 'male', birth: { year: 1902 }, death: { year: 1960 } });
  const mary = p(0, 1, {
    firstName: 'Mary', middleName: 'Elizabeth', surname: 'Carter', maidenName: 'Whitmore', gender: 'female', birth: { month: 6, year: 1905 },
    jobs: [{ id: uid(), title: 'Seamstress', start: {}, end: {} }],
  });
  const thomas = p(1, 1, { firstName: 'Thomas', surname: 'Whitmore', gender: 'male', birth: { year: 1908 }, death: { year: 1971 } });
  const ada = p(2, 1, { firstName: 'Ada', surname: 'Price', gender: 'female', birth: { year: 1910, estimated: true } });
  const george = p(3, 1, {
    firstName: 'George', surname: 'Whitmore', gender: 'male', birth: { year: 1923 },
    sections: [
      {
        id: uid(), title: 'Military service', text: '', templateId: militaryTemplate.id,
        fields: [
          { id: uid(), label: 'Regiment', type: 'text', text: 'Royal Navy', templateFieldId: tf.regiment },
          { id: uid(), label: 'Enlisted', type: 'date', date: { year: 1941 }, templateFieldId: tf.enlisted },
          { id: uid(), label: 'Discharge papers', type: 'attachment', templateFieldId: tf.papers },
        ],
      },
    ],
  });
  const ruth = p(-0.5, 2, { firstName: 'Ruth', surname: 'Carter', gender: 'female', birth: { day: 3, month: 9, year: 1930 } });
  const lily = p(1.5, 2, { firstName: 'Lily', surname: 'Price', gender: 'female', birth: { year: 1935, estimated: true } });

  const people = [edith, arthur, florence, james, mary, thomas, ada, george, ruth, lily];

  const union = (a: Person, b: Person, f: Partial<Union>): Union => ({
    id: uid(), kind: 'union', aId: a.id, bId: b.id, unionKind: 'married', partnerSubtype: '',
    start: {}, end: {}, endReason: '', ...f,
  });
  const parent = (par: Person, child: Person): Relationship => ({ id: uid(), kind: 'parent', parentId: par.id, childId: child.id });

  const relationships: Relationship[] = [
    union(edith, arthur, { start: { year: 1903 }, endReason: 'widowed', end: { day: 14, month: 2, year: 1919 } }),
    union(arthur, florence, { start: { month: 4, year: 1921 } }),
    union(james, mary, { start: { year: 1928 }, endReason: 'divorced', end: { year: 1935 } }),
    union(thomas, ada, { unionKind: 'partner', partnerSubtype: 'long-term', start: { year: 1933, estimated: true } }),
    parent(edith, mary), parent(arthur, mary),
    parent(edith, thomas), parent(arthur, thomas),
    parent(arthur, george), parent(florence, george),
    parent(james, ruth), parent(mary, ruth),
    parent(thomas, lily), parent(ada, lily),
  ];

  return { version: 1, people: Object.fromEntries(people.map((x) => [x.id, x])), relationships, templates: [militaryTemplate] };
}
