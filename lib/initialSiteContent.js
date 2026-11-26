'use strict';

const { DEFAULT_INSTANCE_SETTINGS } = require('./instancePresentation');

function initialSiteContent() {
  const { systemName, subtitle } = DEFAULT_INSTANCE_SETTINGS.identity;
  return {
    hero: {
      mainTitle: `<p>${systemName}</p>`,
      title: '<p>Your space, your way.</p>',
      subtitle: `<p>${subtitle}</p>`,
    },
    sections: [
      {
        id: 'about', label: 'About', template: 'about',
        visible: true, authOnly: false, sortOrder: 0, title: '',
        body: '<p>Welcome to your Athena instance. This is sample content: replace it with your own introduction in Administration &gt; Site Content.</p>',
        photo: '', photoAlt: '', roles: [], company: '',
      },
      {
        id: 'welcome', label: 'Getting started', template: 'text',
        visible: true, authOnly: false, sortOrder: 1,
        title: '<p>Make it yours</p>',
        body: '<p>Choose your site name and assistant identity in Administration &gt; Identity. Customize the design in Layout &amp; Theme, then edit these sample sections in Site Content.</p><p>Use Pages &amp; Order to add, hide or reorder sections. Configure integrations before enabling optional modules or widgets.</p>',
      },
      {
        id: 'contact', label: 'Contact', template: 'contact',
        visible: false, authOnly: false, sortOrder: 2,
        title: '<p>Get in touch</p>', body: '', email: '', socials: [],
      },
    ],
  };
}

module.exports = { initialSiteContent };
