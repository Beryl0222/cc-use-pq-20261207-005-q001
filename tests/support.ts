import { readFileSync } from 'node:fs';
import { dictionary } from '../src/io/schema.js';
import type { BatchItem, DictionaryData } from '../src/io/schema.js';
import { Lexicon } from '../src/text/lexicon.js';

export function sampleDictionary(): DictionaryData {
  return dictionary(JSON.parse(readFileSync('fixtures/dictionary.json','utf8')));
}

export function lexicon(): Lexicon {
  const sample = sampleDictionary();
  return new Lexicon(sample.revision,sample.entries);
}

export function pair(listing: string, certificate: string, caseId = 'stone') : BatchItem {
  return { caseId, listing, certificate, listingVersion:'shop-1',certificateVersion:'lab-2' };
}
