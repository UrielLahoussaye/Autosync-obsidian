import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TARGET_VAULT = String.raw`\\EGIDE\Uriel Lahoussaye\Documents\Mon Cerveau (SYNC)`;
const FALLBACK_TARGET_VAULT = "";
const PLUGIN_FOLDER_NAME = "folder-autosync";

async function deploy() {
  try {
    console.log("🚀 Déploiement du plugin...");

    let targetVault = TARGET_VAULT;

    if (!fs.existsSync(TARGET_VAULT) && FALLBACK_TARGET_VAULT) {
      console.log(
        `⚠️  Target principal non trouvé, utilisation du fallback...`
      );
      targetVault = FALLBACK_TARGET_VAULT;
    }

    if (!fs.existsSync(targetVault)) {
      console.error(`❌ Aucun vault trouvé (ni principal ni fallback).`);
      console.error(`   Vault principal: ${TARGET_VAULT}`);
      if (FALLBACK_TARGET_VAULT) {
        console.error(`   Vault fallback: ${FALLBACK_TARGET_VAULT}`);
      }
      process.exit(1);
    }

    const pluginsPath = path.join(
      targetVault,
      ".obsidian",
      "plugins",
      PLUGIN_FOLDER_NAME
    );

    if (!fs.existsSync(pluginsPath)) {
      console.log(`📁 Création du dossier: ${pluginsPath}`);
      fs.mkdirSync(pluginsPath, { recursive: true });
    }

    const filesToCopy = ["main.js", "manifest.json", "styles.css"];

    for (const file of filesToCopy) {
      const sourcePath = path.join(__dirname, file);
      const targetPath = path.join(pluginsPath, file);

      if (fs.existsSync(sourcePath)) {
        fs.copyFileSync(sourcePath, targetPath);
        console.log(`✅ Copié: ${file}`);
      } else if (file === "styles.css") {
        console.log(`⚠️  Ignoré (optionnel): ${file}`);
      } else {
        console.error(`❌ Fichier manquant: ${file}`);
        process.exit(1);
      }
    }

    console.log("");
    console.log("✨ Déploiement terminé avec succès !");
    console.log(`📍 Emplacement: ${pluginsPath}`);
    console.log("");
    console.log(
      "💡 Redémarrez Obsidian ou rechargez les plugins pour voir les changements."
    );
  } catch (error) {
    console.error("❌ Erreur lors du déploiement:", error.message);
    process.exit(1);
  }
}

deploy();
