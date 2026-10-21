const { google } = require('googleapis');
const { JWT } = require('google-auth-library');

class IndexingService {
  constructor() {
    this.indexing = null;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    try {
      const key = process.env.GOOGLE_PRIVATE_KEY;
      if (!key) {
        throw new Error('GOOGLE_PRIVATE_KEY is not set');
      }
      if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL) {
        throw new Error('GOOGLE_SERVICE_ACCOUNT_EMAIL is not set');
      }
      const auth = new JWT({
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: key.replace(/\\n/g, '\n'),
        scopes: ['https://www.googleapis.com/auth/indexing'],
      });
      this.indexing = google.indexing({ version: 'v3', auth });
      this.initialized = true;
      console.log('✅ Google Indexing API initialized');
    } catch (error) {
      console.error('❌ Indexing API init failed:', error.message);
      throw error;
    }
  }

  async notifyJobPublished(url) {
    try {
      await this.ensureInit();
      if (!this.indexing) return null;
      const response = await this.indexing.urlNotifications.publish({
        requestBody: { url, type: 'URL_UPDATED' },
      });
      console.log(`✅ Indexing notification sent for ${url}`);
      return response.data;
    } catch (error) {
      console.error(`❌ Indexing notification failed for ${url}:`, error.message);
      return null;
    }
  }

  async notifyJobDeleted(url) {
    try {
      await this.ensureInit();
      if (!this.indexing) return null;
      const response = await this.indexing.urlNotifications.publish({
        requestBody: { url, type: 'URL_DELETED' },
      });
      console.log(`✅ Deletion notification sent for ${url}`);
      return response.data;
    } catch (error) {
      console.error(`❌ Deletion notification failed for ${url}:`, error.message);
      return null;
    }
  }

  async ensureInit() {
    if (!this.initialized) await this.initialize();
  }
}

module.exports = new IndexingService();
