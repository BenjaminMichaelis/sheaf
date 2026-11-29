locals {
  environment = var.environment
  tags = merge(var.tags,
    {
      "Environment" = local.environment
  })

  # Planning Center stays unconfigured (the API reports configured: false) until var.planning_center is set.
  planning_center_env = var.planning_center == null ? {} : {
    PlanningCenter__ClientId    = var.planning_center.client_id
    PlanningCenter__RedirectUri = var.planning_center.redirect_uri
    PlanningCenter__ReturnUrl   = var.planning_center.return_url
    PlanningCenter__UserAgent   = var.planning_center.user_agent
  }
  planning_center_secrets = var.planning_center == null ? {} : {
    PlanningCenter__ClientSecret = var.planning_center.client_secret_key_vault_secret_id
  }
}

resource "azurerm_resource_group" "resource_group" {
  name     = "Sheaf-${lower(local.environment)}-rg"
  location = var.location

  tags = local.tags
}
resource "azuread_group" "admins_group" {
  display_name     = "Sheaf-${local.environment}-admins"
  security_enabled = true
}

resource "azurerm_user_assigned_identity" "app_identity" {
  name                = "Sheaf-${lower(local.environment)}-mi"
  location            = azurerm_resource_group.resource_group.location
  resource_group_name = azurerm_resource_group.resource_group.name

  tags = local.tags
}

module "container_app_environment" {
  source = "../modules/container_app_environment"

  container_app_environment_name = "Sheaf-${lower(local.environment)}-cae"
  resource_group                 = azurerm_resource_group.resource_group
  identity_id                    = azurerm_user_assigned_identity.app_identity.principal_id
}

module "backend_container_app" {
  source = "../modules/container_app"

  name                            = "Sheaf-${lower(local.environment)}-backend"
  container_app_environment_id    = module.container_app_environment.container_app_environment_id
  resource_group_name             = azurerm_resource_group.resource_group.name
  identity_id                     = azurerm_user_assigned_identity.app_identity.id
  container_registry_login_server = var.acr_login_server

  env_vars = merge({
    AZURE_CLIENT_ID = azurerm_user_assigned_identity.app_identity.client_id
    # Wraps the Data Protection key ring (cookies, email codes, stored integration tokens). Versionless so the app
    # wraps with the latest key version; older versions stay available to unwrap.
    DataProtection__KeyVaultKeyIdentifier = azurerm_key_vault_key.data_protection.versionless_id
    # Aspire uses ConnectionStrings__<key> naming convention
    ConnectionStrings__Database           = module.sql.connection_string
    APPLICATIONINSIGHTS_CONNECTION_STRING = module.application_insights.application_insights.connection_string
  }, local.planning_center_env)

  key_vault_secrets = local.planning_center_secrets

  depends_on = [module.sql, time_sleep.app_data_protection_key_rbac]
}

data "azurerm_client_config" "current" {}

# Holds the key that wraps the app's Data Protection key ring. Losing the key makes every protected payload unreadable,
# so purge protection is on: a deleted vault or key can be recovered for the retention period.
# Vault names are global DNS names (3-24 characters), and a purge-protected name stays reserved for 90 days after
# deletion, so the name gets a random suffix instead of the environment.
resource "random_string" "key_vault_suffix" {
  length  = 8
  special = false
  upper   = false
}

resource "azurerm_key_vault" "key_vault" {
  name                       = "sheaf-kv-${random_string.key_vault_suffix.result}"
  location                   = azurerm_resource_group.resource_group.location
  resource_group_name        = azurerm_resource_group.resource_group.name
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  purge_protection_enabled   = true
  soft_delete_retention_days = 90

  tags = local.tags
}

# The deploying principal creates the key.
resource "azurerm_role_assignment" "deployer_key_vault_crypto_officer" {
  scope                = azurerm_key_vault.key_vault.id
  role_definition_name = "Key Vault Crypto Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "azurerm_key_vault_key" "data_protection" {
  name         = "data-protection"
  key_vault_id = azurerm_key_vault.key_vault.id
  key_type     = "RSA"
  key_size     = 2048
  key_opts     = ["wrapKey", "unwrapKey"]

  depends_on = [time_sleep.deployer_key_vault_rbac]
}

# Wrap and unwrap only, on this key only.
resource "azurerm_role_assignment" "app_data_protection_key" {
  scope                = azurerm_key_vault_key.data_protection.resource_versionless_id
  role_definition_name = "Key Vault Crypto Service Encryption User"
  principal_id         = azurerm_user_assigned_identity.app_identity.principal_id
}

# Key Vault data-plane role assignments can take minutes to apply; wait before relying on them.
resource "time_sleep" "deployer_key_vault_rbac" {
  create_duration = "120s"
  # Waits again whenever the assignment is replaced.
  triggers = { role_assignment_id = azurerm_role_assignment.deployer_key_vault_crypto_officer.id }
}

resource "time_sleep" "app_data_protection_key_rbac" {
  create_duration = "120s"
  triggers        = { role_assignment_id = azurerm_role_assignment.app_data_protection_key.id }
}

module "sql" {
  source = "../modules/sql"

  resource_group = azurerm_resource_group.resource_group

  server_name   = "Sheaf-${lower(local.environment)}-sqlserver"
  database_name = "Sheaf-${lower(local.environment)}-db"

  tags            = local.tags
  users           = { app_identity = azurerm_user_assigned_identity.app_identity.name }
  sql_admin_group = azuread_group.admins_group
}

module "application_insights" {
  source = "../modules/app_insights"

  environment    = local.environment
  resource_group = azurerm_resource_group.resource_group
  tags           = local.tags

  reader_ids = {
    admins = azuread_group.admins_group.object_id
  }
}