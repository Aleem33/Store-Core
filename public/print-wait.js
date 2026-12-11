import { localize, savedLanguage, translate } from './locale.js?v=2';

const language = savedLanguage();
document.documentElement.lang = language;
document.documentElement.dir = language === 'ur' ? 'rtl' : 'ltr';
document.title = translate(document.title, language);
if (language === 'ur') localize(document.body, language);
