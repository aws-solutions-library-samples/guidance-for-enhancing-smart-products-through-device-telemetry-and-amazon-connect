import { useMemo } from 'react';
import printerImage1 from '../img/prnt-img1.png';
import printerImage2 from '../img/prnt-img2.png';
import printerImage3 from '../img/prnt-img3.jpeg';

const printerImages = [printerImage1, printerImage2, printerImage3];

function PrinterIcon({ width = 100, height = 100, className = '' }) {
  // Randomly select an image on component mount
  const selectedImage = useMemo(() => {
    return printerImages[Math.floor(Math.random() * printerImages.length)];
  }, []);

  return (
    <img 
      src={selectedImage}
      alt="3D Printer"
      width={width}
      height={height}
      className={className}
      style={{ objectFit: 'contain' }}
    />
  );
}

export default PrinterIcon;
