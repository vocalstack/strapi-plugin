const { writeFile } = require('node:fs/promises');

module.exports = {
  register() {},

  /**
   * What a person does by hand on a new project, done at boot for the test: the first
   * Super Admin (as `strapi admin:create-user` does) and a full-access API token, whose
   * key (shown only once) goes to E2E_TOKEN_FILE.
   */
  async bootstrap({ strapi }) {
    const email = process.env.E2E_ADMIN_EMAIL;
    const password = process.env.E2E_ADMIN_PASSWORD;
    if (email && password && !(await strapi.service('admin::user').exists({ email }))) {
      const superAdmin = await strapi.service('admin::role').getSuperAdmin();
      await strapi.service('admin::user').create({ email, firstname: 'E2E', lastname: 'Admin', password, registrationToken: null, isActive: true, roles: [superAdmin.id] });
    }

    const file = process.env.E2E_TOKEN_FILE;
    const tokens = strapi.service('admin::api-token');
    if (file && !(await tokens.exists({ name: 'e2e' }))) {
      const token = await tokens.create({ name: 'e2e', description: 'e2e/run.sh', type: 'full-access', lifespan: null });
      await writeFile(file, token.accessKey, { mode: 0o600 });
    }
  },
};
