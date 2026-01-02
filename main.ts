import { App, Plugin, PluginSettingTab, Setting, Notice, TFolder, normalizePath } from 'obsidian';
import * as fs from 'fs';
import * as path from 'path';

interface SyncRule {
	id: string;
	sourcePath: string;
	targetPath: string;
	targetPaths: string[];
	enabled: boolean;
	bidirectional: boolean;
}

interface FolderAutoSyncSettings {
	syncRules: SyncRule[];
	autoSyncEnabled: boolean;
	autoSyncInterval: number;
}

const DEFAULT_SETTINGS: FolderAutoSyncSettings = {
	syncRules: [],
	autoSyncEnabled: true,
	autoSyncInterval: 300000
}

export default class FolderAutoSyncPlugin extends Plugin {
	settings: FolderAutoSyncSettings;
	syncIntervalId: number | null = null;
	statusBarItem: HTMLElement;

	async onload() {
		await this.loadSettings();

		this.statusBarItem = this.addStatusBarItem();
		this.updateStatusBar();

		this.addRibbonIcon('sync', 'Synchroniser maintenant', async () => {
			await this.syncAll();
		});

		this.addCommand({
			id: 'sync-all-folders',
			name: 'Synchroniser tous les dossiers',
			callback: async () => {
				await this.syncAll();
			}
		});

		this.addCommand({
			id: 'toggle-auto-sync',
			name: 'Activer/Désactiver la synchronisation automatique',
			callback: async () => {
				this.settings.autoSyncEnabled = !this.settings.autoSyncEnabled;
				await this.saveSettings();
				this.updateAutoSync();
				new Notice(`Synchronisation automatique ${this.settings.autoSyncEnabled ? 'activée' : 'désactivée'}`);
			}
		});

		this.addSettingTab(new FolderAutoSyncSettingTab(this.app, this));

		this.updateAutoSync();
	}

	onunload() {
		if (this.syncIntervalId !== null) {
			window.clearInterval(this.syncIntervalId);
		}
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.updateStatusBar();
	}

	updateStatusBar() {
		const activeRules = this.settings.syncRules.filter(r => r.enabled).length;
		const autoStatus = this.settings.autoSyncEnabled ? '🟢' : '⚫';
		this.statusBarItem.setText(`${autoStatus} Sync: ${activeRules} règle(s)`);
	}

	updateAutoSync() {
		if (this.syncIntervalId !== null) {
			window.clearInterval(this.syncIntervalId);
			this.syncIntervalId = null;
		}

		if (this.settings.autoSyncEnabled && this.settings.autoSyncInterval > 0) {
			this.syncIntervalId = window.setInterval(async () => {
				await this.syncAll(true);
			}, this.settings.autoSyncInterval);
		}

		this.updateStatusBar();
	}

	async syncAll(silent: boolean = false) {
		const enabledRules = this.settings.syncRules.filter(r => r.enabled);
		
		if (enabledRules.length === 0) {
			if (!silent) {
				new Notice('Aucune règle de synchronisation active');
			}
			return;
		}

		let successCount = 0;
		let errorCount = 0;

		for (const rule of enabledRules) {
			try {
				await this.syncFolder(rule);
				successCount++;
			} catch (error) {
				console.error(`Erreur lors de la synchronisation de ${rule.sourcePath}:`, error);
				errorCount++;
				if (!silent) {
					new Notice(`Erreur: ${rule.sourcePath} - ${error.message}`);
				}
			}
		}

		if (!silent) {
			if (errorCount === 0) {
				new Notice(`✅ ${successCount} dossier(s) synchronisé(s) avec succès`);
			} else {
				new Notice(`⚠️ ${successCount} réussi(s), ${errorCount} erreur(s)`);
			}
		}
	}

	async syncFolder(rule: SyncRule) {
		const vaultPath = (this.app.vault.adapter as any).basePath;
		const sourcePath = path.join(vaultPath, rule.sourcePath);

		if (!fs.existsSync(sourcePath)) {
			throw new Error(`Le dossier source n'existe pas: ${rule.sourcePath}`);
		}

		if (!fs.statSync(sourcePath).isDirectory()) {
			throw new Error(`Le chemin source n'est pas un dossier: ${rule.sourcePath}`);
		}

		const targetPath = this.getAvailableTargetPath(rule);
		if (!targetPath) {
			throw new Error(`Aucun chemin de destination disponible pour: ${rule.sourcePath}`);
		}

		if (rule.bidirectional) {
			await this.syncBidirectional(sourcePath, targetPath);
		} else {
			await this.copyDirectory(sourcePath, targetPath);
		}
	}

	getAvailableTargetPath(rule: SyncRule): string | null {
		const allPaths = [rule.targetPath, ...(rule.targetPaths || [])].filter(p => p && p.trim() !== '');

		for (const targetPath of allPaths) {
			try {
				const parentDir = path.dirname(targetPath);
				if (fs.existsSync(parentDir)) {
					return targetPath;
				}
			} catch (error) {
				continue;
			}
		}

		return null;
	}

	async copyDirectory(source: string, target: string) {
		if (!fs.existsSync(target)) {
			fs.mkdirSync(target, { recursive: true });
		}

		const entries = fs.readdirSync(source, { withFileTypes: true });

		for (const entry of entries) {
			const sourcePath = path.join(source, entry.name);
			const targetPath = path.join(target, entry.name);

			if (entry.name === '.obsidian') {
				continue;
			}

			if (entry.isDirectory()) {
				await this.copyDirectory(sourcePath, targetPath);
			} else {
				const sourceStats = fs.statSync(sourcePath);
				let shouldCopy = true;

				if (fs.existsSync(targetPath)) {
					const targetStats = fs.statSync(targetPath);
					if (sourceStats.mtime <= targetStats.mtime && sourceStats.size === targetStats.size) {
						shouldCopy = false;
					}
				}

				if (shouldCopy) {
					fs.copyFileSync(sourcePath, targetPath);
					fs.utimesSync(targetPath, sourceStats.atime, sourceStats.mtime);
				}
			}
		}
	}

	async syncBidirectional(source: string, target: string) {
		if (!fs.existsSync(target)) {
			fs.mkdirSync(target, { recursive: true });
		}

		const sourceFiles = this.getAllFiles(source);
		const targetFiles = this.getAllFiles(target);

		const allPaths = new Set([...sourceFiles.keys(), ...targetFiles.keys()]);

		for (const relativePath of allPaths) {
			const sourcePath = path.join(source, relativePath);
			const targetPath = path.join(target, relativePath);

			const sourceExists = fs.existsSync(sourcePath);
			const targetExists = fs.existsSync(targetPath);

			if (sourceExists && targetExists) {
				const sourceStats = fs.statSync(sourcePath);
				const targetStats = fs.statSync(targetPath);

				if (sourceStats.mtime > targetStats.mtime) {
					fs.copyFileSync(sourcePath, targetPath);
					fs.utimesSync(targetPath, sourceStats.atime, sourceStats.mtime);
				} else if (targetStats.mtime > sourceStats.mtime) {
					fs.copyFileSync(targetPath, sourcePath);
					fs.utimesSync(sourcePath, targetStats.atime, targetStats.mtime);
				}
			} else if (sourceExists && !targetExists) {
				const dir = path.dirname(targetPath);
				if (!fs.existsSync(dir)) {
					fs.mkdirSync(dir, { recursive: true });
				}
				const sourceStats = fs.statSync(sourcePath);
				fs.copyFileSync(sourcePath, targetPath);
				fs.utimesSync(targetPath, sourceStats.atime, sourceStats.mtime);
			} else if (!sourceExists && targetExists) {
				const dir = path.dirname(sourcePath);
				if (!fs.existsSync(dir)) {
					fs.mkdirSync(dir, { recursive: true });
				}
				const targetStats = fs.statSync(targetPath);
				fs.copyFileSync(targetPath, sourcePath);
				fs.utimesSync(sourcePath, targetStats.atime, targetStats.mtime);
			}
		}
	}

	getAllFiles(dir: string, baseDir: string = dir): Map<string, boolean> {
		const files = new Map<string, boolean>();

		if (!fs.existsSync(dir)) {
			return files;
		}

		const entries = fs.readdirSync(dir, { withFileTypes: true });

		for (const entry of entries) {
			if (entry.name === '.obsidian') {
				continue;
			}

			const fullPath = path.join(dir, entry.name);
			const relativePath = path.relative(baseDir, fullPath);

			if (entry.isDirectory()) {
				const subFiles = this.getAllFiles(fullPath, baseDir);
				subFiles.forEach((value, key) => files.set(key, value));
			} else {
				files.set(relativePath, true);
			}
		}

		return files;
	}
}

class FolderAutoSyncSettingTab extends PluginSettingTab {
	plugin: FolderAutoSyncPlugin;

	constructor(app: App, plugin: FolderAutoSyncPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl('h2', { text: 'Folder AutoSync - Paramètres' });

		new Setting(containerEl)
			.setName('Synchronisation automatique')
			.setDesc('Active la synchronisation automatique en arrière-plan')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.autoSyncEnabled)
				.onChange(async (value) => {
					this.plugin.settings.autoSyncEnabled = value;
					await this.plugin.saveSettings();
					this.plugin.updateAutoSync();
				}));

		new Setting(containerEl)
			.setName('Intervalle de synchronisation')
			.setDesc('Délai entre chaque synchronisation automatique (en secondes)')
			.addText(text => text
				.setPlaceholder('300')
				.setValue(String(this.plugin.settings.autoSyncInterval / 1000))
				.onChange(async (value) => {
					const seconds = parseInt(value);
					if (!isNaN(seconds) && seconds > 0) {
						this.plugin.settings.autoSyncInterval = seconds * 1000;
						await this.plugin.saveSettings();
						this.plugin.updateAutoSync();
					}
				}));

		containerEl.createEl('h3', { text: 'Règles de synchronisation' });

		const rulesContainer = containerEl.createDiv('sync-rules-container');

		this.plugin.settings.syncRules.forEach((rule, index) => {
			this.createRuleSetting(rulesContainer, rule, index);
		});

		new Setting(containerEl)
			.addButton(button => button
				.setButtonText('Ajouter une règle')
				.setCta()
				.onClick(async () => {
					const newRule: SyncRule = {
						id: Date.now().toString(),
						sourcePath: '',
						targetPath: '',
						targetPaths: [],
						enabled: true,
						bidirectional: false
					};
					this.plugin.settings.syncRules.push(newRule);
					await this.plugin.saveSettings();
					this.display();
				}));
	}

	createRuleSetting(container: HTMLElement, rule: SyncRule, index: number) {
		const ruleContainer = container.createDiv('sync-rule');
		ruleContainer.style.border = '1px solid var(--background-modifier-border)';
		ruleContainer.style.padding = '10px';
		ruleContainer.style.marginBottom = '10px';
		ruleContainer.style.borderRadius = '5px';

		new Setting(ruleContainer)
			.setName(`Règle ${index + 1}`)
			.setDesc(`ID: ${rule.id}`)
			.addToggle(toggle => toggle
				.setValue(rule.enabled)
				.setTooltip('Activer/Désactiver cette règle')
				.onChange(async (value) => {
					rule.enabled = value;
					await this.plugin.saveSettings();
				}))
			.addButton(button => button
				.setButtonText('Supprimer')
				.setWarning()
				.onClick(async () => {
					this.plugin.settings.syncRules.splice(index, 1);
					await this.plugin.saveSettings();
					this.display();
				}));

		new Setting(ruleContainer)
			.setName('Dossier source (dans le vault)')
			.setDesc('Chemin relatif depuis la racine du vault (ex: Notes/Projets)')
			.addText(text => text
				.setPlaceholder('Notes/Projets')
				.setValue(rule.sourcePath)
				.onChange(async (value) => {
					rule.sourcePath = normalizePath(value);
					await this.plugin.saveSettings();
				}));

		new Setting(ruleContainer)
			.setName('Dossier de destination (principal)')
			.setDesc('Chemin absolu sur votre ordinateur (ex: C:\\Users\\...)')
			.addText(text => {
				text.inputEl.style.width = '100%';
				text
					.setPlaceholder('C:\\Users\\...')
					.setValue(rule.targetPath)
					.onChange(async (value) => {
						rule.targetPath = value;
						await this.plugin.saveSettings();
					});
			});

		if (!rule.targetPaths) {
			rule.targetPaths = [];
		}

		const secondaryPathsContainer = ruleContainer.createDiv('secondary-paths');
		secondaryPathsContainer.style.marginLeft = '20px';
		secondaryPathsContainer.style.marginTop = '10px';

		rule.targetPaths.forEach((secondaryPath, pathIndex) => {
			new Setting(secondaryPathsContainer)
				.setName(`Destination secondaire ${pathIndex + 1}`)
				.setDesc('Utilisé si le chemin précédent n\'est pas disponible')
				.addText(text => {
					text.inputEl.style.width = '100%';
					text
						.setPlaceholder('C:\\Backup\\...')
						.setValue(secondaryPath)
						.onChange(async (value) => {
							rule.targetPaths[pathIndex] = value;
							await this.plugin.saveSettings();
						});
				})
				.addButton(button => button
					.setButtonText('Supprimer')
					.setWarning()
					.onClick(async () => {
						rule.targetPaths.splice(pathIndex, 1);
						await this.plugin.saveSettings();
						this.display();
					}));
		});

		new Setting(secondaryPathsContainer)
			.addButton(button => button
				.setButtonText('+ Ajouter un chemin secondaire')
				.onClick(async () => {
					rule.targetPaths.push('');
					await this.plugin.saveSettings();
					this.display();
				}));

		new Setting(ruleContainer)
			.setName('Synchronisation bidirectionnelle')
			.setDesc('Active la synchronisation dans les deux sens (vault ↔ destination). Les fichiers les plus récents écrasent les plus anciens.')
			.addToggle(toggle => toggle
				.setValue(rule.bidirectional)
				.onChange(async (value) => {
					rule.bidirectional = value;
					await this.plugin.saveSettings();
				}));

		new Setting(ruleContainer)
			.addButton(button => button
				.setButtonText('Tester cette règle')
				.onClick(async () => {
					try {
						await this.plugin.syncFolder(rule);
						new Notice('✅ Synchronisation réussie !');
					} catch (error) {
						new Notice(`❌ Erreur: ${error.message}`);
					}
				}));
	}
}
