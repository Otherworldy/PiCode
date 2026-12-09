import {SHORTCUT_COMMANDS} from "@picode/shared";
import {useAppKeyboard,type AppKeyboardHandlers} from "@/hooks/useAppKeyboard.js";
import {usePluginPaletteCommands} from "@/native-plugin-gui/index.js";
export function AppKeyboardConnector({handlers,pluginsEnabled}:{handlers:AppKeyboardHandlers;pluginsEnabled:boolean}){
 const plugins=usePluginPaletteCommands();
 useAppKeyboard(pluginsEnabled?{...handlers,...plugins.handlers}:handlers,pluginsEnabled?[...SHORTCUT_COMMANDS,...plugins.entries]:SHORTCUT_COMMANDS);
 return null;
}
