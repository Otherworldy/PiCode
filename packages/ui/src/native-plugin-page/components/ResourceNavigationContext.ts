import {createContext,useContext} from "react";
import type {ResourceDestination} from "@picode/shared";

/** Navigation is window-local. It never goes through a workspace broadcast. */
export type PageResourceNavigator=(workspaceKey:string,destination:ResourceDestination)=>boolean;
const Context=createContext<PageResourceNavigator|null>(null);
export const PageResourceNavigationProvider=Context.Provider;
export const usePageResourceNavigator=()=>useContext(Context);
