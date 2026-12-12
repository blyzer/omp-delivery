import { settings } from "omp-delivery-core";
import { register } from "omp-delivery-omp";
import { providers } from "./index.js";

export default function extension(omp) {
  register(omp, settings(), { providers });
}
