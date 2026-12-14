// Tenant-first data access (see SC_Teams/docs/TENANT_DB_REDESIGN.md).
module.exports = {
  tenantRepo: require("./tenantRepo"),
  tenantUserRepo: require("./tenantUserRepo"),
  teamRepo: require("./teamRepo"),
  accessRepo: require("./accessRepo"),
  incidentRepo: require("./incidentRepo"),
  sosRepo: require("./sosRepo"),
};
